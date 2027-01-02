import {registerStudio} from './studio'
import * as vscode from 'vscode';
import { registerCommands } from './commands';
import { registerDock } from './dock/view';
import { closePreview } from './preview';
import { registerSessionIndicator } from './sessionIndicator';
import { createSessionWatcher } from './sessions';
import { initSessionDomains } from './sessionDomains';
import { registerToolReminder } from './toolDates';
import { registerReminder } from './updates';
import { registerUsage } from './usage';

export function activate(context: vscode.ExtensionContext): void {
  initSessionDomains(context);
  const watcher = createSessionWatcher(context);
  context.subscriptions.push(watcher);
  registerSessionIndicator(context, watcher);
  registerUsage(context, watcher);
  registerCommands(context, watcher);
  registerDock(context, watcher);registerStudio(context,watcher);
  registerReminder(context);
  registerToolReminder(context);
  void watcher.refresh();
}

/** VS Code waits for this, so the forwarder container does not stay behind. */
export function deactivate(): Promise<void> {
  return closePreview();
}
