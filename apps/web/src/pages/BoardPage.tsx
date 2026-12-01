import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { AppHeader } from '../components/AppHeader';
import { Button } from '../components/Button';
import { Chip } from '../components/Chip';
import { LoadingState, MessageState } from '../components/PageState';
import { Toast } from '../components/Toast';
import { useAuth } from '../auth/AuthProvider';
import { UserMenu } from '../features/auth/UserMenu';
import { BoardCanvas } from '../features/board/components/BoardCanvas';
import { MembersDialog } from '../features/board/components/MembersDialog';
import { PresenceStack } from '../features/board/components/PresenceStack';
import { SyncStatus } from '../features/board/components/SyncStatus';
import { ViewSwitch } from '../features/board/components/ViewSwitch';
import { boardErrorMessage, isNotFound } from '../features/board/error-message';
import { canEditBoard, roleLabels } from '../features/board/permissions';
import { presenceView } from '../features/board/presence';
import { useBoard } from '../features/board/queries';
import { useBoardRealtime } from '../features/board/use-board-realtime';
import { useCardPanel } from '../features/card/use-card-panel';
import type { SyncState } from '../features/board/types';
import { type Connectivity, useConnectivity } from '../offline/connectivity';
import { useOfflineStore } from '../offline/OfflineProvider';

// TipTap, Yjs и Hocuspocus грузятся только при открытии карточки
const CardPanel = lazy(() => import('../features/card/components/CardPanel'));

function syncState(status: Connectivity, version: number): SyncState {
  switch (status) {
    case 'synced':
      return { kind: 'synced', version };
    case 'offline':
      return { kind: 'offline', queued: 0 };
    case 'reconnecting':
      return { kind: 'reconnecting' };
    case 'connecting':
      return { kind: 'connecting' };
  }
}

/** Пока грузится чанк панели карточки */
function CardPanelFallback() {
  return (
    <div className="fixed inset-0 z-30 flex items-start justify-center bg-bg/70 px-4 py-12 backdrop-blur-[6px]">
      <div
        role="status"
        aria-label="Открываем карточку"
        className="flex w-full max-w-[760px] flex-col gap-3 rounded-card border border-divider bg-surface p-6 shadow-lg"
      >
        <span className="h-5 w-1/2 animate-pulse rounded-chip bg-neutral-200" />
        <span className="h-3.5 w-full animate-pulse rounded-chip bg-neutral-200" />
        <span className="h-3.5 w-2/3 animate-pulse rounded-chip bg-neutral-200" />
      </div>
    </div>
  );
}

const linkClass = 'text-accent-700 underline-offset-[3px] hover:text-accent hover:underline';

function BackToBoards() {
  return (
    <Link
      to="/boards"
      className="rounded-control border border-divider px-3 py-[7px] text-[13px] font-extrabold text-ink hover:border-accent/60"
    >
      К списку досок
    </Link>
  );
}

export function BoardPage() {
  const { boardId = '' } = useParams();
  const query = useBoard(boardId);
  // 404 важнее офлайн-кэша: доступа больше нет, старую копию доски не показываем
  const lost = isNotFound(query.error);
  const board = lost ? undefined : query.data;
  const [membersOpen, setMembersOpen] = useState(false);
  const membersButton = useRef<HTMLButtonElement>(null);
  const { state } = useAuth();
  const { presence, setDragging } = useBoardRealtime(boardId);
  const connectivity = useConnectivity();
  const view = presenceView(presence, state.status === 'authenticated' ? state.user.id : null);
  const panel = useCardPanel(board);
  const offline = useOfflineStore();
  const meId = state.status === 'authenticated' ? state.user.id : null;

  // Доступ к доске потерян: офлайн-копии описаний её карточек больше не нужны
  useEffect(() => {
    if (lost && meId) void offline.forgetBoardDocs(meId, boardId);
  }, [lost, meId, boardId, offline]);

  let content;
  if (board) {
    content = <BoardCanvas board={board} onDraggingChange={setDragging} onOpenCard={panel.open} />;
  } else if (query.isPending && query.fetchStatus === 'paused') {
    content = (
      <MessageState
        title="Нет соединения"
        message="Эта доска ещё не сохранена на устройстве. Она откроется, когда появится соединение."
        actions={<BackToBoards />}
      />
    );
  } else if (query.isPending) {
    content = <LoadingState label="Загружаем доску…" />;
  } else if (lost) {
    content = (
      <MessageState
        title="Доска не найдена"
        message="Возможно, её удалили или у вас нет к ней доступа."
        actions={<BackToBoards />}
      />
    );
  } else {
    content = (
      <MessageState
        tone="danger"
        title="Не удалось загрузить доску"
        message={boardErrorMessage(query.error)}
        actions={
          <>
            <Button onClick={() => void query.refetch()} disabled={query.isFetching}>
              Попробовать снова
            </Button>
            <BackToBoards />
          </>
        }
      />
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-app text-ink">
      <AppHeader
        subtitle={
          <>
            <Link to="/boards" className={linkClass}>
              Мои доски
            </Link>
            {board && <> · {board.title}</>}
          </>
        }
        start={
          board && (
            <>
              <ViewSwitch value="board" />
              {!canEditBoard(board.role) && <Chip>{roleLabels[board.role]}</Chip>}
            </>
          )
        }
        end={
          <>
            {board && <PresenceStack presence={view.presence} users={view.users} />}
            {board && <SyncStatus state={syncState(connectivity.status, board.version)} />}
            {board && (
              <Button
                ref={membersButton}
                variant="secondary"
                aria-haspopup="dialog"
                onClick={() => setMembersOpen(true)}
              >
                Участники
              </Button>
            )}
            <UserMenu />
          </>
        }
      />
      {content}
      {board && membersOpen && (
        <MembersDialog
          boardId={board.id}
          role={board.role}
          onClose={() => setMembersOpen(false)}
          returnFocusRef={membersButton}
        />
      )}
      {board && panel.card && (
        <Suspense fallback={<CardPanelFallback />}>
          <CardPanel
            key={panel.card.id}
            boardId={board.id}
            card={panel.card}
            canEdit={canEditBoard(board.role)}
            onClose={panel.close}
            onGone={panel.gone}
            returnFocusRef={panel.returnFocusRef}
          />
        </Suspense>
      )}
      {panel.notice && <Toast message={panel.notice} onClose={panel.clearNotice} />}
    </div>
  );
}
