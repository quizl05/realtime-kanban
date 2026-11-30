import type { User } from '../features/board/types';

const sizes = {
  sm: 'size-[22px] rounded-chip text-[9px]',
  md: 'size-[30px] rounded-control text-[11px] shadow-avatar-ring',
} as const;

interface AvatarProps {
  user: User;
  size?: keyof typeof sizes;
  title?: string;
}

export function Avatar({ user, size = 'sm', title = user.fullName }: AvatarProps) {
  return (
    <span
      title={title}
      // Цвет пользователя приходит из данных, поэтому задаётся инлайном
      style={{ backgroundColor: user.color }}
      className={`grid flex-none place-items-center font-extrabold text-white ${sizes[size]}`}
    >
      {user.initials}
    </span>
  );
}
