import { useDeferredValue, useEffect, useRef, useState } from 'react';

import { applyFormat, type FormatKind, type TextSelection } from '../lib/markdown-toolbar';
import { MarkdownToolbar } from './MarkdownToolbar';
import { MarkdownView } from './MarkdownView';
import { MarkdownWindow } from './MarkdownWindow';
import { t } from '../lib/i18n';

/** Документация элемента: Markdown с панелью форматирования и предпросмотром. */
export function DocumentationEditor({
  value,
  title,
  onChange,
  preserveLineBreaks = false,
}: {
  value: string;
  title?: string;
  onChange: (next: string) => void;
  /** Заметки показывают пустые строки и переносы как в редакторе. */
  preserveLineBreaks?: boolean;
}) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  // По умолчанию документация открывается в режиме просмотра.
  const [preview, setPreview] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const previewText = useDeferredValue(value);
  // Выделение, которое нужно восстановить после обновления value из родителя.
  const [pendingSelection, setPendingSelection] = useState<
    (TextSelection & { nonce: number }) | null
  >(null);

  useEffect(() => {
    if (!pendingSelection) {
      return;
    }
    const textarea = textareaRef.current;
    if (textarea) {
      textarea.setSelectionRange(pendingSelection.start, pendingSelection.end);
    }
    setPendingSelection(null);
  }, [pendingSelection]);

  const format = (kind: FormatKind) => {
    const textarea = textareaRef.current;
    if (!textarea) {
      return;
    }
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const result = applyFormat(kind, value, start, end);
    setPendingSelection({ ...result, nonce: Date.now() });
    onChange(result.value);
  };

  return (
    <div className="docs-editor">
      <MarkdownToolbar onFormat={format} disabled={preview}>
        <button
          type="button"
          className={
            preview ? 'docs-editor__preview docs-editor__preview--active' : 'docs-editor__preview'
          }
          aria-pressed={preview}
          aria-label={preview ? t('Редактирование') : t('Предпросмотр')}
          title={preview ? t('Вернуться к редактированию') : t('Предпросмотр Markdown')}
          onClick={() => setPreview((current) => !current)}
        >
          {preview ? '✎' : '👁'}
        </button>
        <button
          type="button"
          className="docs-editor__preview"
          title={t('Открыть большое окно с предпросмотром')}
          aria-label={t('Окно')}
          onClick={() => setExpanded(true)}
        >
          ⤢
        </button>
      </MarkdownToolbar>
      {preview ? (
        <div className="docs-editor__preview-pane">
          <MarkdownView text={previewText} preserveLineBreaks={preserveLineBreaks} />
        </div>
      ) : (
        <textarea
          ref={textareaRef}
          rows={6}
          value={value}
          placeholder={t('Markdown: # заголовок, **жирный**, [ссылка](https://example.com)')}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      <MarkdownWindow
        open={expanded}
        title={title || t('элемент')}
        value={value}
        onChange={onChange}
        onClose={() => setExpanded(false)}
        preserveLineBreaks={preserveLineBreaks}
      />
    </div>
  );
}
