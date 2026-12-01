import { useRef, useState } from 'react';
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
import { CardPanel } from '../features/card/components/CardPanel';
import { useCardPanel } from '../features/card/use-card-panel';
import { useConnectionStatus } from '../realtime/RealtimeProvider';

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
  const board = query.data;
  const [membersOpen, setMembersOpen] = useState(false);
  const membersButton = useRef<HTMLButtonElement>(null);
  const { state } = useAuth();
  const { presence, setDragging } = useBoardRealtime(boardId);
  const connection = useConnectionStatus();
  const view = presenceView(presence, state.status === 'authenticated' ? state.user.id : null);
  const panel = useCardPanel(board);

  let content;
  if (board) {
    content = <BoardCanvas board={board} onDraggingChange={setDragging} onOpenCard={panel.open} />;
  } else if (query.isPending) {
    content = <LoadingState label="Загружаем доску…" />;
  } else if (isNotFound(query.error)) {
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
            {board && <SyncStatus state={{ kind: connection }} />}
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
        <CardPanel
          key={panel.card.id}
          boardId={board.id}
          card={panel.card}
          canEdit={canEditBoard(board.role)}
          onClose={panel.close}
          onGone={panel.gone}
          returnFocusRef={panel.returnFocusRef}
        />
      )}
      {panel.notice && <Toast message={panel.notice} onClose={panel.clearNotice} />}
    </div>
  );
}
