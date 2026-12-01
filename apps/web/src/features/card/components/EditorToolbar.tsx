import { type Editor, useEditorState } from '@tiptap/react';

interface Tool {
  label: string;
  /** Подсказка с горячей клавишей */
  hint: string;
  text: string;
  isActive: (editor: Editor) => boolean;
  run: (editor: Editor) => void;
}

const tools: Tool[] = [
  {
    label: 'Жирный',
    hint: 'Ctrl+B',
    text: 'Ж',
    isActive: (e) => e.isActive('bold'),
    run: (e) => e.chain().focus().toggleBold().run(),
  },
  {
    label: 'Курсив',
    hint: 'Ctrl+I',
    text: 'К',
    isActive: (e) => e.isActive('italic'),
    run: (e) => e.chain().focus().toggleItalic().run(),
  },
  {
    label: 'Заголовок',
    hint: 'Ctrl+Alt+2',
    text: 'H',
    isActive: (e) => e.isActive('heading', { level: 2 }),
    run: (e) => e.chain().focus().toggleHeading({ level: 2 }).run(),
  },
  {
    label: 'Маркированный список',
    hint: 'Ctrl+Shift+8',
    text: '•',
    isActive: (e) => e.isActive('bulletList'),
    run: (e) => e.chain().focus().toggleBulletList().run(),
  },
  {
    label: 'Нумерованный список',
    hint: 'Ctrl+Shift+7',
    text: '1.',
    isActive: (e) => e.isActive('orderedList'),
    run: (e) => e.chain().focus().toggleOrderedList().run(),
  },
  {
    label: 'Цитата',
    hint: 'Ctrl+Shift+B',
    text: '❝',
    isActive: (e) => e.isActive('blockquote'),
    run: (e) => e.chain().focus().toggleBlockquote().run(),
  },
  {
    label: 'Код',
    hint: 'Ctrl+E',
    text: '</>',
    isActive: (e) => e.isActive('code'),
    run: (e) => e.chain().focus().toggleCode().run(),
  },
];

/** Панель форматирования; состояние кнопок через aria-pressed */
export function EditorToolbar({ editor }: { editor: Editor }) {
  const active = useEditorState({
    editor,
    selector: ({ editor: current }) => tools.map((tool) => tool.isActive(current)),
  });

  return (
    <div
      role="toolbar"
      aria-label="Форматирование описания"
      className="flex flex-wrap gap-1 rounded-group border border-divider bg-bg/40 p-1"
    >
      {tools.map((tool, index) => {
        const pressed = active[index] ?? false;
        return (
          <button
            key={tool.label}
            type="button"
            aria-label={tool.label}
            aria-pressed={pressed}
            title={`${tool.label} (${tool.hint})`}
            // Кнопка не забирает фокус у редактора: выделение остаётся на месте
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => tool.run(editor)}
            className={`min-w-8 cursor-pointer rounded-segment px-2 py-1 text-[13px] font-extrabold transition-colors ${
              pressed
                ? 'bg-linear-135 from-accent to-sky text-bg'
                : 'text-neutral-800 hover:bg-neutral-200 hover:text-ink'
            }`}
          >
            {tool.text}
          </button>
        );
      })}
    </div>
  );
}
