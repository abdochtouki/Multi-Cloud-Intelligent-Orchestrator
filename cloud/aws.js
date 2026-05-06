/**
 * cloud/aws.js
 * AWS adapter for start/stop/resize actions.
 */

import {
  AutoScalingClient,
  DescribeAutoScalingGroupsCommand,
  UpdateAutoScalingGroupCommand
} from "@aws-sdk/client-auto-scaling";
import { EC2Client, StopInstancesCommand, StartInstancesCommand } from "@aws-sdk/client-ec2";

function parseJsonEnv(value) {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function getAwsRegion() {
  return process.env.AWS_REGION || "";
}

function getInstanceMap() {
  const map = parseJsonEnv(process.env.AWS_NODE_INSTANCE_MAP);
  if (map) return map;

  const ids = (process.env.AWS_INSTANCE_IDS || "")
    .split(",")
    .map(v => v.trim())
    .filter(Boolean);
  return ids.length ? { aws: ids } : {};
}

function buildClients(region) {
  return {
    asg: new AutoScalingClient({ region }),
    ec2: new EC2Client({ region })
  };
}

async function scaleAutoScalingGroup(asgClient, direction) {
  const groupName = process.env.AWS_ASG_NAME || "";
  if (!groupName) return { executed: false, reason: "AWS_ASG_NAME not set" };

  const describe = await asgClient.send(
    new DescribeAutoScalingGroupsCommand({ AutoScalingGroupNames: [groupName] })
  );

  const group = describe.AutoScalingGroups?.[0];
  if (!group) return { executed: false, reason: "ASG not found" };

  const minSize = group.MinSize ?? 1;
  const maxSize = group.MaxSize ?? group.DesiredCapacity ?? 1;
  const current = group.DesiredCapacity ?? minSize;

  const next = direction === "up"
    ? Math.min(current + 1, maxSize)
    : Math.max(current - 1, minSize);

  if (next === current) {
    return { executed: false, reason: "ASG already at limit", desiredCapacity: current };
  }

  await asgClient.send(
    new UpdateAutoScalingGroupCommand({
      AutoScalingGroupName: groupName,
      DesiredCapacity: next
    })
  );

  return { executed: true, desiredCapacity: next };
}

async function stopInstances(ec2Client, instanceIds) {
  if (!instanceIds.length) return { executed: false, reason: "No AWS instances mapped" };
  await ec2Client.send(new StopInstancesCommand({ InstanceIds: instanceIds }));
  return { executed: true, instances: instanceIds };
}

async function startInstances(ec2Client, instanceIds) {
  if (!instanceIds.length) return { executed: false, reason: "No AWS instances mapped" };
  await ec2Client.send(new StartInstancesCommand({ InstanceIds: instanceIds }));
  return { executed: true, instances: instanceIds };
}

export async function executeAwsAction(action, nodes) {
  const region = getAwsRegion();
  if (!region) return { executed: false, reason: "AWS_REGION not set" };

  const { asg, ec2 } = buildClients(region);
  const instanceMap = getInstanceMap();
  const instanceIds = (nodes || []).flatMap(n => instanceMap[n] || []);

  if (action === "scale_down") {
    if (process.env.AWS_ASG_NAME) {
      return scaleAutoScalingGroup(asg, "down");
    }
    return stopInstances(ec2, instanceIds);
  }

  if (action === "scale_up" || action === "prepare_scale") {
    if (process.env.AWS_ASG_NAME) {
      return scaleAutoScalingGroup(asg, "up");
    }
    return startInstances(ec2, instanceIds);
  }

  return { executed: false, reason: "Unsupported AWS action" };
}
