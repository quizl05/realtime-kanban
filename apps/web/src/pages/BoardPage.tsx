import { useParams } from 'react-router';
import { AppHeader } from '../components/AppHeader';
import { UserMenu } from '../features/auth/UserMenu';
import { BoardCanvas } from '../features/board/components/BoardCanvas';
import { PresenceStack } from '../features/board/components/PresenceStack';
import { SyncStatus } from '../features/board/components/SyncStatus';
import { ViewSwitch } from '../features/board/components/ViewSwitch';
import { useBoard } from '../features/board/use-board';

export function BoardPage() {
  const { boardId = '' } = useParams();
  const { data: board, isPending, isError } = useBoard(boardId);

  if (isPending) {
    return <p className="p-6 text-neutral-700">Загружаем доску…</p>;
  }
  if (isError) {
    return <p className="p-6 text-danger-soft">Не удалось загрузить доску</p>;
  }

  return (
    <div className="flex min-h-screen flex-col bg-app text-ink">
      <AppHeader
        subtitle={`${board.workspace} · ${board.title}`}
        start={<ViewSwitch value="board" />}
        end={
          <>
            <PresenceStack presence={board.presence} users={board.users} />
            <SyncStatus state={{ kind: 'synced', version: board.version }} />
            <UserMenu />
          </>
        }
      />
      <BoardCanvas columns={board.columns} users={board.users} />
    </div>
  );
}
