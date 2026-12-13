import { useEffect } from 'react';
import { ChatView } from './features/chat/ChatView';
import { ContactsView } from './features/contacts/ContactsView';
import { LocalAiDiscoveryModal } from './features/contacts/LocalAiDiscoveryModal';
import { NavRail } from './features/layout/NavRail';
import { PluginsView } from './features/plugins/PluginsView';
import { ProjectsView } from './features/projects/ProjectsView';
import { ChatList } from './features/sidebar/ChatList';
import { RightPanel } from './features/workspace/RightPanel';
import { connectDaemonWs } from './lib/ws';
import { useAppStore } from './stores/useAppStore';

export function App() {
  const { activeNav, toasts, dismissToast, handleWsEvent, setDaemonConnected } =
    useAppStore();

  useEffect(() => {
    const disconnect = connectDaemonWs(
      (event) => handleWsEvent(event),
      (connected) => setDaemonConnected(connected),
    );
    return disconnect;
  }, [handleWsEvent, setDaemonConnected]);

  return (
    <div className="flex h-screen w-screen overflow-hidden">
      <NavRail />

      {activeNav === 'chats' && (
        <>
          <ChatList />
          <ChatView />
          <RightPanel />
        </>
      )}
      {activeNav === 'contacts' && <ContactsView />}
      {activeNav === 'plugins' && <PluginsView />}
      {activeNav === 'projects' && <ProjectsView />}

      <LocalAiDiscoveryModal />

      {/* Toasts */}
      {toasts.length > 0 && (
        <div className="fixed top-4 right-4 z-50 flex flex-col gap-2">
          {toasts.map((t) => (
            <div
              key={t.id}
              onClick={() => dismissToast(t.id)}
              className="cursor-pointer rounded-lg border px-3.5 py-2 text-xs font-medium shadow-lg"
              style={{
                background:
                  t.kind === 'error'
                    ? '#fa5151'
                    : t.kind === 'success'
                      ? '#07c160'
                      : 'var(--bg-panel)',
                color: t.kind === 'info' ? 'var(--text-primary)' : '#ffffff',
                borderColor: 'var(--border-color)',
              }}
            >
              {t.text}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
export default App;
