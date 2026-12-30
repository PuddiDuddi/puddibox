const vscode = require('vscode');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path');
exports.run = async function () {
  const extension = vscode.extensions.getExtension('local.puddibox');
  assert(extension);
  await extension.activate();
  const commands = await vscode.commands.getCommands(true);
  assert(commands.includes('puddibox.images'));
  await vscode.commands.executeCommand('puddibox.dock.focus');
  await vscode.commands.executeCommand('puddibox.images');
  await new Promise((resolve) => setTimeout(resolve, 3000));
  const tabs = vscode.window.tabGroups.all.flatMap((group) => group.tabs.map((t) => t.label));
  assert(
    tabs.some((t) => t.includes('puddibox')),
    JSON.stringify(tabs),
  );
  await vscode.commands.executeCommand('puddibox.images', 'winTools');
  await new Promise((resolve) => setTimeout(resolve, 3800));
  fs.writeFileSync(
    path.resolve(__dirname, '../out/host-result.txt'),
    'PASS ' + vscode.version + ' ' + tabs.join(', '),
  );
};
