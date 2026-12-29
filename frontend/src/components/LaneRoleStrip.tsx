import { t } from '../lib/i18n';
import type { LaneRole } from '../lib/lane-layout';

interface ViewboxLike {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
}

/**
 * Липкие подписи ролей у левого края холста. Появляются, только когда
 * заголовок дорожки ушёл за левую границу экрана при панораме или зуме,
 * и выстраиваются по вертикали на месте своих дорожек.
 */
export function LaneRoleStrip({
  lanes,
  viewbox,
  selectedId,
  onSelect,
  onRename,
}: {
  lanes: LaneRole[];
  viewbox: ViewboxLike;
  selectedId: string | null;
  onSelect: (laneId: string) => void;
  onRename: (laneId: string) => void;
}) {
  const viewWidth = viewbox.width * viewbox.scale;
  const viewHeight = viewbox.height * viewbox.scale;
  if (lanes.length === 0 || viewWidth <= 0 || viewHeight <= 0 || viewbox.scale <= 0) {
    return null;
  }
  const visible = lanes.filter((lane) => {
    if (!lane.isHorizontal) {
      return false;
    }
    const left = (lane.x - viewbox.x) * viewbox.scale;
    const top = (lane.y - viewbox.y) * viewbox.scale;
    const bottom = (lane.y + lane.height - viewbox.y) * viewbox.scale;
    return left < -1 && bottom > 0 && top < viewHeight;
  });
  if (visible.length === 0) {
    return null;
  }
  return (
    <div className="lane-roles" role="navigation" aria-label={t('Роли на дорожках')}>
      {visible.map((lane) => {
        const top = Math.max(0, (lane.y - viewbox.y) * viewbox.scale);
        const bottom = Math.min(viewHeight, (lane.y + lane.height - viewbox.y) * viewbox.scale);
        const height = bottom - top;
        if (height < 18) {
          return null;
        }
        // Ярлык стоит посередине дорожки: `top` задаёт его середину, а
        // translate в CSS поднимает его на половину собственной высоты.
        const center = top + height / 2;
        return (
          <button
            key={lane.id}
            type="button"
            className={['lane-role', lane.id === selectedId ? 'lane-role--selected' : '']
              .filter(Boolean)
              .join(' ')}
            style={{ top: center, maxHeight: Math.max(20, height - 4) }}
            title={t('{0} — дорожка; двойной щелчок, чтобы переименовать', { 0: lane.name })}
            aria-label={t('Роль «{0}»', { 0: lane.name })}
            data-lane-role={lane.id}
            onClick={() => onSelect(lane.id)}
            onDoubleClick={() => onRename(lane.id)}
          >
            <span>{lane.name}</span>
          </button>
        );
      })}
    </div>
  );
}
