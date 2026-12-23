import * as vscode from 'vscode';
import { registerCommands } from './commands';
import { registerDock } from './dock/view';
import { registerSessionIndicator } from './sessionIndicator';
import { createSessionWatcher } from './sessions';
import { registerUsage } from './usage';

export function activate(context: vscode.ExtensionContext): void {
  const watcher = createSessionWatcher(context);
  context.subscriptions.push(watcher);
  registerSessionIndicator(context, watcher);
  registerUsage(context, watcher);
  registerCommands(context, watcher);
  registerDock(context, watcher);
  void watcher.refresh();
}

export function deactivate(): void {}
