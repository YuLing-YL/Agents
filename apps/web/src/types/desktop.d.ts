export interface WeAgentDesktopBridge {
  isElectron: boolean;
  pickDirectory: () => Promise<string | null>;
  openInFinder: (targetPath: string) => Promise<void>;
  setBadgeCount: (count: number) => Promise<void>;
  restartDaemon?: () => Promise<boolean>;
  openDaemonLog?: () => Promise<void>;
}

declare global {
  interface Window {
    weagentDesktop?: WeAgentDesktopBridge;
  }
}

export {};
