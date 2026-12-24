import { t } from '../lib/i18n'; /** 4.16: имя и аватар владельца на карточке и в шапке редактора. */

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).slice(0, 2);
  return parts.map((part) => part.charAt(0).toUpperCase()).join('') || '?';
}

/** Устойчивый цвет аватара: один и тот же человек выглядит одинаково. */
function hue(name: string): number {
  let hash = 0;
  for (const char of name) {
    hash = (hash * 31 + char.charCodeAt(0)) % 360;
  }
  return hash;
}

export function OwnerBadge({
  name,
  avatar,
  deleted = false,
  className = '',
}: {
  name: string | null | undefined;
  avatar?: string | null;
  deleted?: boolean;
  className?: string;
}) {
  const label = name || (deleted ? t('Удалённый пользователь') : t('Без владельца'));
  return (
    <span
      className={`owner-badge${className ? ` ${className}` : ''}`}
      title={deleted ? t('{0} (учётная запись удалена)', { 0: label }) : label}
    >
      {avatar && !deleted ? (
        <img className="owner-badge__avatar owner-badge__avatar--image" src={avatar} alt="" />
      ) : (
        <span
          className="owner-badge__avatar"
          aria-hidden="true"
          style={{ background: `hsl(${hue(label)} 52% 42%)` }}
        >
          {initials(label)}
        </span>
      )}
      <span className="owner-badge__name">{label}</span>
      {deleted ? <span className="owner-badge__deleted">{t('удалён')}</span> : null}
    </span>
  );
}
