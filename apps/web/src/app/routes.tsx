import { Navigate, type RouteObject } from 'react-router';
import { RequireAuth } from '../auth/RequireAuth';
import { BoardPage } from '../pages/BoardPage';
import { BoardsPage } from '../pages/BoardsPage';
import { LoginPage } from '../pages/LoginPage';
import { RegisterPage } from '../pages/RegisterPage';

export const routes: RouteObject[] = [
  { path: '/login', element: <LoginPage /> },
  { path: '/register', element: <RegisterPage /> },
  {
    // Всё остальное только для вошедших: без сессии RequireAuth ведёт на /login
    element: <RequireAuth />,
    children: [
      { path: '/', element: <Navigate to="/boards" replace /> },
      { path: '/boards', element: <BoardsPage /> },
      { path: '/boards/:boardId', element: <BoardPage /> },
    ],
  },
];
