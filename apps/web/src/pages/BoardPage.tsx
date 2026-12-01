import { Link, useParams } from 'react-router';
import { AppHeader } from '../components/AppHeader';
import { Button } from '../components/Button';
import { Chip } from '../components/Chip';
import { LoadingState, MessageState } from '../components/PageState';
import { UserMenu } from '../features/auth/UserMenu';
import { BoardCanvas } from '../features/board/components/BoardCanvas';
import { ViewSwitch } from '../features/board/components/ViewSwitch';
import { boardErrorMessage, isNotFound } from '../features/board/error-message';
import { canEditBoard, roleLabels } from '../features/board/permissions';
import { useBoard } from '../features/board/queries';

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

  let content;
  if (board) {
    content = <BoardCanvas board={board} />;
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
        end={<UserMenu />}
      />
      {content}
    </div>
  );
}
