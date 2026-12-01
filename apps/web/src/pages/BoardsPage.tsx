import { type FormEvent, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import type { BoardSummary } from '../api/types';
import { AppHeader } from '../components/AppHeader';
import { Button } from '../components/Button';
import { Chip } from '../components/Chip';
import { FormError } from '../components/FormError';
import { LoadingState, MessageState } from '../components/PageState';
import { TITLE_MAX_LENGTH } from '../components/TitleForm';
import { TextField } from '../components/TextField';
import { UserMenu } from '../features/auth/UserMenu';
import { boardErrorMessage } from '../features/board/error-message';
import { roleLabels } from '../features/board/permissions';
import { useBoards, useCreateBoard } from '../features/board/queries';
import type { BoardsNotice } from '../features/board/use-board-realtime';
import { useWriteAccess } from '../offline/connectivity';

/** Сообщение, с которым сюда увели с доски (удалили из участников, доску удалили) */
function noticeOf(state: unknown): string | null {
  if (typeof state !== 'object' || state === null || !('notice' in state)) return null;
  const { notice } = state as BoardsNotice;
  return typeof notice === 'string' ? notice : null;
}

export function BoardsPage() {
  const boards = useBoards();
  const location = useLocation();
  const [notice, setNotice] = useState(() => noticeOf(location.state));

  let content;
  if (boards.data) {
    content = boards.data.length > 0 ? <BoardList boards={boards.data} /> : <EmptyBoards />;
  } else if (boards.isPending && boards.fetchStatus === 'paused') {
    content = (
      <MessageState
        title="Нет соединения"
        message="Список досок ещё не сохранён на устройстве. Он загрузится, когда появится соединение."
      />
    );
  } else if (boards.isPending) {
    content = <LoadingState label="Загружаем доски…" />;
  } else {
    content = (
      <MessageState
        tone="danger"
        title="Не удалось загрузить доски"
        message={boardErrorMessage(boards.error)}
        actions={
          <Button onClick={() => void boards.refetch()} disabled={boards.isFetching}>
            Попробовать снова
          </Button>
        }
      />
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-app text-ink">
      <AppHeader subtitle="Мои доски" end={<UserMenu />} />
      <main className="mx-auto flex w-full max-w-[960px] flex-1 flex-col gap-8 px-6 py-10">
        <div className="flex flex-wrap items-end justify-between gap-6">
          <div className="flex flex-col gap-1">
            <h1 className="font-heading text-[25px] leading-tight font-extrabold tracking-[-0.015em]">
              Доски
            </h1>
            <p className="text-sm text-neutral-700">Выберите доску или создайте новую.</p>
          </div>
          <CreateBoardForm />
        </div>
        {notice && (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-group border border-danger/45 bg-danger/12 px-4 py-3 text-sm text-danger-soft"
          >
            <p className="flex-1">{notice}</p>
            <Button variant="ghost" size="sm" onClick={() => setNotice(null)}>
              Закрыть
            </Button>
          </div>
        )}
        {content}
      </main>
    </div>
  );
}

function CreateBoardForm() {
  const navigate = useNavigate();
  const create = useCreateBoard();
  const [title, setTitle] = useState('');

  const { canWrite } = useWriteAccess();
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed || !canWrite) return;
    create.mutate(trimmed, { onSuccess: (board) => void navigate(`/boards/${board.id}`) });
  };

  return (
    <form onSubmit={onSubmit} className="flex w-full max-w-[420px] flex-col gap-2">
      {create.isError && <FormError message={boardErrorMessage(create.error)} />}
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <TextField
            label="Название новой доски"
            name="title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={TITLE_MAX_LENGTH}
            placeholder="Например, «Портфолио»"
            required
          />
        </div>
        <Button
          type="submit"
          writes
          disabled={create.isPending || !title.trim()}
          className="whitespace-nowrap"
        >
          {create.isPending ? 'Создаём…' : 'Создать доску'}
        </Button>
      </div>
    </form>
  );
}

function BoardList({ boards }: { boards: BoardSummary[] }) {
  return (
    <ul aria-label="Ваши доски" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {boards.map((board) => (
        <li key={board.id}>
          <Link
            to={`/boards/${board.id}`}
            className="flex h-full animate-rise flex-col gap-3 rounded-card border border-divider bg-surface bg-linear-to-b from-accent-100/40 to-transparent p-4 transition duration-300 ease-[cubic-bezier(.2,.8,.2,1)] hover:-translate-y-[3px] hover:border-accent/55 hover:shadow-card-hover focus-visible:border-accent focus-visible:outline-none"
          >
            <span className="font-heading text-[17px] leading-[1.3] font-extrabold break-words">
              {board.title}
            </span>
            <span>
              <Chip tone={board.role === 'owner' ? 'accent' : 'neutral'}>
                {roleLabels[board.role]}
              </Chip>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function EmptyBoards() {
  return (
    <section className="flex flex-col items-center gap-2 rounded-card border border-dashed border-divider px-6 py-14 text-center">
      <h2 className="font-heading text-xl font-extrabold">Пока нет ни одной доски</h2>
      <p className="max-w-[360px] text-sm text-neutral-700">
        Введите название выше и нажмите «Создать доску». Доски, куда вас пригласят, тоже появятся
        здесь.
      </p>
    </section>
  );
}
