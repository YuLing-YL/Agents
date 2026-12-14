import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('weagentDesktop', {
  isElectron: true,
  pickDirectory: () =>
    ipcRenderer.invoke('weagent:pickDirectory') as Promise<string | null>,
  openInFinder: (targetPath: string) =>
    ipcRenderer.invoke('weagent:openInFinder', targetPath) as Promise<void>,
  setBadgeCount: (count: number) =>
    ipcRenderer.invoke('weagent:setBadgeCount', count) as Promise<void>,
  restartDaemon: () =>
    ipcRenderer.invoke('weagent:restartDaemon') as Promise<boolean>,
  openDaemonLog: () =>
    ipcRenderer.invoke('weagent:openDaemonLog') as Promise<void>,
});
