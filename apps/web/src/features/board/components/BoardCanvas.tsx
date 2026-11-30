import type { Board } from '../types';
import { BoardColumn } from './BoardColumn';

type BoardCanvasProps = Pick<Board, 'columns' | 'users'>;

/** Горизонтально прокручиваемая область с колонками доски */
export function BoardCanvas({ columns, users }: BoardCanvasProps) {
  return (
    <main className="flex-1 overflow-x-auto">
      <div className="relative flex w-max items-start px-6 pt-6 pb-40">
        {columns.map((column) => (
          <BoardColumn key={column.id} column={column} users={users} />
        ))}
      </div>
    </main>
  );
}
