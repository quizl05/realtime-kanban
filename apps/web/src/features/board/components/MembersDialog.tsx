import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type RefObject, useState } from 'react';
import { useNavigate } from 'react-router';
import type { AssignableRole, BoardRole, Member } from '../../../api/types';
import { useAuth } from '../../../auth/AuthProvider';
import { Button } from '../../../components/Button';
import { ConfirmDelete } from '../../../components/ConfirmDelete';
import { Dialog } from '../../../components/Dialog';
import { FormError } from '../../../components/FormError';
import { TextField } from '../../../components/TextField';
import { addMemberErrorMessage, boardErrorMessage, memberErrorMessage } from '../error-message';
import {
  forgetBoard,
  useAddMember,
  useLeaveBoard,
  useMembers,
  useRemoveMember,
  useUpdateMemberRole,
} from '../members-queries';
import { roleLabels } from '../permissions';
import { useWriteAccess } from '../../../offline/connectivity';

const ROLES: BoardRole[] = ['owner', 'editor', 'viewer'];
const ASSIGNABLE: AssignableRole[] = ['editor', 'viewer'];

const selectClass =
  'cursor-pointer rounded-control border border-divider bg-surface px-2.5 py-1.5 text-[13px] text-ink transition-colors hover:border-neutral-400 focus-visible:border-accent focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-45';

interface MembersDialogProps {
  boardId: string;
  /** Роль текущего пользователя из ответа GET /boards/:boardId */
  role: BoardRole;
  onClose: () => void;
  /** Кнопка, открывшая окно: на неё вернётся фокус */
  returnFocusRef?: RefObject<HTMLElement | null>;
}

/** Участники доски: owner управляет составом и ролями, остальные видят список и могут выйти */
export function MembersDialog({ boardId, role, onClose, returnFocusRef }: MembersDialogProps) {
  const { state } = useAuth();
  const meId = state.status === 'authenticated' ? state.user.id : null;
  const isOwner = role === 'owner';
  const members = useMembers(boardId);

  const owners = members.data?.filter((m) => m.role === 'owner').length ?? 0;
  const soleOwner = isOwner && owners === 1;

  return (
    <Dialog
      title="Участники доски"
      onClose={onClose}
      {...(returnFocusRef ? { returnFocusRef } : {})}
    >
      {isOwner && <AddMemberForm boardId={boardId} />}

      {members.isPending && (
        <p role="status" className="text-sm text-neutral-700">
          Загружаем участников…
        </p>
      )}
      {members.isError && <FormError message={boardErrorMessage(members.error)} />}
      {members.data && (
        <ul aria-label="Участники" className="flex flex-col divide-y divide-divider">
          {members.data.map((member) => (
            <MemberRow
              key={member.id}
              boardId={boardId}
              member={member}
              isMe={member.id === meId}
              canManage={isOwner}
              // Единственного owner нельзя понизить или удалить: сервер ответит 409
              locked={member.role === 'owner' && owners === 1}
            />
          ))}
        </ul>
      )}

      {/* Выйти может любой, кроме единственного owner; удалить себя из строки списка нельзя */}
      {members.data && !soleOwner && <LeaveBoard boardId={boardId} />}
      {soleOwner && (
        <p className="text-xs text-neutral-600">
          Вы единственный владелец. Чтобы сменить свою роль или выйти, сначала назначьте владельцем
          другого участника.
        </p>
      )}
    </Dialog>
  );
}

function AddMemberForm({ boardId }: { boardId: string }) {
  const add = useAddMember(boardId);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<AssignableRole>('editor');

  const { canWrite } = useWriteAccess();
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = email.trim();
    if (!trimmed || !canWrite) return;
    add.mutate({ email: trimmed, role }, { onSuccess: () => setEmail('') });
  };

  return (
    <form
      onSubmit={onSubmit}
      aria-label="Добавить участника"
      className="flex flex-col gap-3 rounded-group border border-divider p-3"
    >
      {add.isError && <FormError message={addMemberErrorMessage(add.error)} />}
      <TextField
        label="Email пользователя"
        type="email"
        autoComplete="off"
        value={email}
        onChange={(event) => {
          setEmail(event.target.value);
          if (add.isError) add.reset();
        }}
        required
      />
      <div className="flex items-center gap-2">
        <label className="flex items-center gap-2 text-[13px] text-neutral-700">
          Роль
          <select
            value={role}
            onChange={(event) => setRole(event.target.value as AssignableRole)}
            className={selectClass}
          >
            {ASSIGNABLE.map((r) => (
              <option key={r} value={r}>
                {roleLabels[r]}
              </option>
            ))}
          </select>
        </label>
        <div className="flex-1" />
        <Button type="submit" writes disabled={add.isPending || !email.trim()}>
          {add.isPending ? 'Добавляем…' : 'Добавить'}
        </Button>
      </div>
      {add.isSuccess && (
        <p role="status" className="text-xs text-accent-700">
          {add.data.name} теперь участник доски.
        </p>
      )}
    </form>
  );
}

interface MemberRowProps {
  boardId: string;
  member: Member;
  isMe: boolean;
  canManage: boolean;
  locked: boolean;
}

function MemberRow({ boardId, member, isMe, canManage, locked }: MemberRowProps) {
  const updateRole = useUpdateMemberRole(boardId);
  const remove = useRemoveMember(boardId);
  const write = useWriteAccess();
  const error = updateRole.error ?? remove.error;
  const name = isMe ? `${member.name} (вы)` : member.name;

  return (
    <li className="flex flex-col gap-2 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[15px] font-semibold">{name}</span>
          <span className="truncate text-xs text-neutral-700">{member.email}</span>
        </div>

        {canManage ? (
          <>
            <select
              aria-label={`Роль участника ${member.name}`}
              value={member.role}
              disabled={locked || updateRole.isPending || !write.canWrite}
              title={write.hint ?? undefined}
              onChange={(event) =>
                updateRole.mutate({ userId: member.id, role: event.target.value as BoardRole })
              }
              className={selectClass}
            >
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {roleLabels[r]}
                </option>
              ))}
            </select>
            {!locked && !isMe && (
              <ConfirmDelete
                label={`Удалить участника ${member.name}`}
                question={`Удалить ${member.name} с доски? Доступ к ней пропадёт сразу.`}
                pending={remove.isPending}
                onConfirm={() => remove.mutate(member.id)}
              />
            )}
          </>
        ) : (
          <span className="rounded-chip bg-neutral-200 px-2 py-0.5 text-[11px] text-neutral-800">
            {roleLabels[member.role]}
          </span>
        )}
      </div>
      {error && <FormError message={memberErrorMessage(error)} />}
    </li>
  );
}

function LeaveBoard({ boardId }: { boardId: string }) {
  const leave = useLeaveBoard(boardId);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const onLeave = () =>
    leave.mutate(undefined, {
      onSuccess: () => {
        // Сначала уходим со страницы доски, потом чистим её кэш: иначе страница
        // успеет перезапросить доску и мелькнёт «Доска не найдена»
        void Promise.resolve(navigate('/boards', { replace: true })).then(() =>
          forgetBoard(queryClient, boardId),
        );
      },
    });

  return (
    <div className="flex flex-col gap-2 border-t border-divider pt-4">
      {leave.isError && <FormError message={memberErrorMessage(leave.error)} />}
      <ConfirmDelete
        label="Покинуть доску"
        triggerText="Покинуть доску"
        triggerVariant="secondary"
        confirmText="Да, выйти"
        question="Покинуть доску? Вернуться получится, только если владелец добавит вас снова."
        pending={leave.isPending}
        onConfirm={onLeave}
      />
    </div>
  );
}
