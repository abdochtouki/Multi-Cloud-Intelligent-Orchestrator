/**
 * cloud/azure.js
 * Azure adapter for start/stop/resize actions.
 */

import { DefaultAzureCredential } from "@azure/identity";
import { ComputeManagementClient } from "@azure/arm-compute";

function parseJsonEnv(value) {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function getAzureConfig() {
  return {
    subscriptionId: process.env.AZURE_SUBSCRIPTION_ID || "",
    resourceGroup: process.env.AZURE_RESOURCE_GROUP || ""
  };
}

function getVmMap() {
  const map = parseJsonEnv(process.env.AZURE_NODE_VM_MAP);
  if (map) return map;

  const vmName = process.env.AZURE_VM_NAME || "";
  return vmName ? { azure: [vmName] } : {};
}

function buildClient(subscriptionId) {
  const credential = new DefaultAzureCredential();
  return new ComputeManagementClient(credential, subscriptionId);
}

async function deallocateVms(client, resourceGroup, vmNames) {
  if (!vmNames.length) return { executed: false, reason: "No Azure VMs mapped" };

  for (const vmName of vmNames) {
    await client.virtualMachines.beginDeallocateAndWait(resourceGroup, vmName);
  }

  return { executed: true, vms: vmNames };
}

async function startVms(client, resourceGroup, vmNames) {
  if (!vmNames.length) return { executed: false, reason: "No Azure VMs mapped" };

  for (const vmName of vmNames) {
    await client.virtualMachines.beginStartAndWait(resourceGroup, vmName);
  }

  return { executed: true, vms: vmNames };
}

export async function executeAzureAction(action, nodes) {
  const { subscriptionId, resourceGroup } = getAzureConfig();
  if (!subscriptionId) return { executed: false, reason: "AZURE_SUBSCRIPTION_ID not set" };
  if (!resourceGroup) return { executed: false, reason: "AZURE_RESOURCE_GROUP not set" };

  const client = buildClient(subscriptionId);
  const vmMap = getVmMap();
  const vmNames = (nodes || []).flatMap(n => vmMap[n] || []);

  if (action === "scale_down") {
    return deallocateVms(client, resourceGroup, vmNames);
  }

  if (action === "scale_up" || action === "prepare_scale") {
    return startVms(client, resourceGroup, vmNames);
  }

  return { executed: false, reason: "Unsupported Azure action" };
}
