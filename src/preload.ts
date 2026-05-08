import { contextBridge, ipcRenderer, webUtils } from 'electron';

type LauncherStep = {
  id: string;
  appPath: string;
  resolvedPath?: string;
  appName: string;
  stepName: string;
  args: string;
  delaySeconds: number;
  iconDataUrl?: string;
};

type Workflow = {
  id: string;
  name: string;
  steps: LauncherStep[];
  createdAt: string;
  updatedAt: string;
};

type AppConfig = {
  workflows: Workflow[];
  defaultWorkflowId?: string;
  darkMode: boolean;
};

type LaunchLog = {
  level: 'info' | 'success' | 'warning' | 'error';
  message: string;
  time: string;
};

contextBridge.exposeInMainWorld('launcher', {
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  inspectFile: (filePath: string) => ipcRenderer.invoke('file:inspect', filePath),
  loadConfig: () => ipcRenderer.invoke('config:load') as Promise<AppConfig>,
  saveConfig: (config: AppConfig) => ipcRenderer.invoke('config:save', config),
  launchWorkflow: (workflow: Workflow) => ipcRenderer.invoke('workflow:launch', workflow),
  launchDefaultWorkflow: () => ipcRenderer.invoke('workflow:launch-default'),
  onLaunchLog: (callback: (log: LaunchLog) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, log: LaunchLog) => callback(log);
    ipcRenderer.on('launch-log', listener);
    return () => ipcRenderer.removeListener('launch-log', listener);
  },
});
