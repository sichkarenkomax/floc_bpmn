import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { createPortal } from 'react-dom';

export interface SelectMenuOption {
  value: string;
  label: string;
  disabled?: boolean;
}

interface SelectMenuProps {
  ariaLabel: string;
  value: string;
  options: SelectMenuOption[];
  onChange: (value: string) => void;
  className?: string;
  disabled?: boolean;
}

/**
 * Выпадающий список с собственной раскрывающейся панелью: системный `<select>`
 * на Linux нельзя оформить под тему, а options рисуются ОС. Кнопка повторяет
 * роль combobox, пункты — role=option.
 *
 * Список рендерится в PORTAL с position: fixed, чтобы его не обрезали
 * границы диалогов (например, окна экспорта) и scroll-контейнеры.
 */
export function SelectMenu({
  ariaLabel,
  value,
  options,
  onChange,
  className,
  disabled = false,
}: SelectMenuProps) {
  const [open, setOpen] = useState(false);
  const [listStyle, setListStyle] = useState<CSSProperties>({});
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const selected = options.find((option) => option.value === value) ?? options[0];

  const updatePosition = useCallback(() => {
    const button = trigger.current;
    if (!button) {
      return;
    }
    const rect = button.getBoundingClientRect();
    const margin = 8;
    const gap = 4;
    const listHeight = list.current?.scrollHeight ?? Math.min(360, options.length * 34 + 8);
    const spaceBelow = Math.max(0, window.innerHeight - rect.bottom - margin - gap);
    const spaceAbove = Math.max(0, rect.top - margin - gap);
    const openUp = spaceBelow < Math.min(listHeight, 220) && spaceAbove > spaceBelow;
    const maxHeight = Math.max(120, Math.min(360, openUp ? spaceAbove : spaceBelow));
    const width = Math.min(280, Math.max(rect.width, list.current?.scrollWidth ?? rect.width));
    const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
    const top = openUp
      ? Math.max(margin, rect.top - Math.min(listHeight, maxHeight) - gap)
      : rect.bottom + gap;
    setListStyle({
      position: 'fixed',
      zIndex: 1000,
      top,
      left,
      right: 'auto',
      minWidth: rect.width,
      maxWidth: 280,
      maxHeight,
      overflowY: 'auto',
      width: 'max-content',
    });
  }, [options.length]);

  useLayoutEffect(() => {
    if (open) {
      updatePosition();
    }
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const closeOutside = (event: MouseEvent) => {
      if (
        event.target instanceof Node &&
        !root.current?.contains(event.target) &&
        !list.current?.contains(event.target)
      ) {
        setOpen(false);
      }
    };
    const closeEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    const reposition = (event?: Event) => {
      if (event?.target instanceof Node && list.current?.contains(event.target)) {
        return;
      }
      updatePosition();
    };
    document.addEventListener('mousedown', closeOutside);
    document.addEventListener('keydown', closeEscape);
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      document.removeEventListener('mousedown', closeOutside);
      document.removeEventListener('keydown', closeEscape);
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [open, updatePosition]);

  return (
    <div className={className ? `select-menu ${className}` : 'select-menu'} ref={root}>
      <button
        type="button"
        ref={trigger}
        className="select-menu__trigger"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="select-menu__value">{selected?.label}</span>
        <span className="select-menu__chevron" aria-hidden="true" />
      </button>
      {open
        ? createPortal(
            <ul
              ref={list}
              className="select-menu__list select-menu__list--portal"
              role="listbox"
              aria-label={ariaLabel}
              style={listStyle}
            >
              {options.map((option) => (
                <li key={option.value}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={option.value === value}
                    disabled={option.disabled}
                    className={
                      option.value === value
                        ? 'select-menu__option select-menu__option--active'
                        : 'select-menu__option'
                    }
                    onClick={() => {
                      onChange(option.value);
                      setOpen(false);
                    }}
                  >
                    {option.label}
                    {option.value === value ? (
                      <span className="select-menu__check" aria-hidden="true">
                        ✓
                      </span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>,
            document.body,
          )
        : null}
    </div>
  );
}
