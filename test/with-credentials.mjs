// Prints the workflow with the test credentials selected in its nodes, which is
// what a person does by hand in the editor. Nothing else is changed.
import { readFileSync } from 'node:fs';

const byNodeType = {
  'n8n-nodes-base.crypto': 'crypto',
  'n8n-nodes-base.googleSheets': 'googleApi',
  'n8n-nodes-base.telegram': 'telegramApi',
  'n8n-nodes-base.httpRequest': 'anthropicApi',
};
const workflow = JSON.parse(readFileSync(process.argv[2], 'utf8'));
for (const node of workflow.nodes) {
  const type = byNodeType[node.type];
  if (type) node.credentials = { [type]: { id: `test-${type}`, name: `Test ${type}` } };
}
console.log(JSON.stringify(workflow));
