import { Navigate, type RouteObject } from 'react-router';
import { demoBoard } from '../features/board/demo-board';
import { BoardPage } from '../pages/BoardPage';

export const routes: RouteObject[] = [
  { path: '/', element: <Navigate to={`/boards/${demoBoard.id}`} replace /> },
  { path: '/boards/:boardId', element: <BoardPage /> },
];
