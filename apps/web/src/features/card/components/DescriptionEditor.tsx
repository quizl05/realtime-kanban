import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCaret from '@tiptap/extension-collaboration-caret';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { useEffect } from 'react';
import { avatarColor } from '../../board/presence';
import type { CollabSession, CollabUser } from '../use-collab-session';
import { EditorToolbar } from './EditorToolbar';

/** Поле Yjs с описанием (XmlFragment для Collaboration). getText на этом имени не используем */
export const DESCRIPTION_FIELD = 'description';

// Цвет курсора берём по id пользователя из токенов темы: CollaborationCaret пропускает
// только #rrggbb, а цвета у нас — переменные темы (--color-avatar-N)
const caretColorOf = (user: Record<string, unknown>) =>
  typeof user.id === 'string' ? avatarColor(user.id) : 'var(--color-neutral-500)';

function renderCaret(user: Record<string, unknown>): HTMLElement {
  const caret = document.createElement('span');
  caret.className = 'collab-caret';
  caret.style.setProperty('--caret-color', caretColorOf(user));
  const label = document.createElement('span');
  label.className = 'collab-caret__label';
  label.textContent = typeof user.name === 'string' ? user.name : '';
  caret.append(label);
  return caret;
}

function renderSelection(user: Record<string, unknown>) {
  return {
    nodeName: 'span',
    class: 'collab-selection',
    style: `--caret-color: ${caretColorOf(user)}`,
  };
}

interface DescriptionEditorProps {
  session: CollabSession;
  user: CollabUser | null;
  editable: boolean;
}

/**
 * Описание карточки: TipTap поверх Yjs-документа card:<cardId>.
 * Создавать только после загрузки документа (с сервера или из локальной копии): иначе TipTap
 * запишет в пустой Y.Doc начальный абзац, и документ будет выглядеть «загруженным».
 */
export function DescriptionEditor({ session, user, editable }: DescriptionEditorProps) {
  const { awareness } = session.provider;

  const editor = useEditor(
    {
      extensions: [
        // Встроенная история StarterKit конфликтует с Yjs: undo/redo даёт Collaboration
        StarterKit.configure({ undoRedo: false }),
        Collaboration.configure({ document: session.doc, field: DESCRIPTION_FIELD }),
        ...(awareness && user
          ? [
              CollaborationCaret.configure({
                provider: { awareness },
                user,
                render: renderCaret,
                selectionRender: renderSelection,
              }),
            ]
          : []),
      ],
      editable,
      editorProps: {
        attributes: {
          role: 'textbox',
          'aria-multiline': 'true',
          'aria-label': 'Описание карточки',
          'aria-readonly': String(!editable),
          class: 'description-editor',
        },
      },
    },
    // Новый документ (другая карточка или переподключение панели) — новый редактор
    [session],
  );

  // Роль сменилась: редактор переключается без пересоздания и без перезагрузки страницы
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.setEditable(editable);
    editor.view.dom.setAttribute('aria-readonly', String(!editable));
  }, [editor, editable]);

  return (
    <div className="flex flex-col gap-2">
      {editable && editor && <EditorToolbar editor={editor} />}
      <EditorContent editor={editor} />
    </div>
  );
}
