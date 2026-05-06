/**
 * cloud/index.js
 * Routes cloud actions to provider adapters.
 */

import { executeAwsAction } from "./aws.js";
import { executeAzureAction } from "./azure.js";

export async function executeCloudAction(action, affectedNodes) {
  const nodes = Array.isArray(affectedNodes) && affectedNodes.length
    ? affectedNodes
    : ["azure", "aws"];

  const results = {};

  if (nodes.includes("aws")) {
    results.aws = await executeAwsAction(action, ["aws"]);
  }

  if (nodes.includes("azure")) {
    results.azure = await executeAzureAction(action, ["azure"]);
  }

  return results;
}
