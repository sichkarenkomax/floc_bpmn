import DrilldownModule from 'bpmn-js/lib/features/drilldown';
import Modeler from 'bpmn-js/lib/Modeler';
import { getPlaneIdFromShape } from 'bpmn-js/lib/util/DrilldownUtil';
import camundaModdle from 'camunda-bpmn-moddle/resources/camunda.json';
import minimapModule from 'diagram-js-minimap';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { createPortal } from 'react-dom';

import 'bpmn-js/dist/assets/diagram-js.css';
import 'bpmn-js/dist/assets/bpmn-js.css';
import 'bpmn-js/dist/assets/bpmn-font/css/bpmn.css';
import 'diagram-js-minimap/assets/diagram-js-minimap.css';

import {
  ApiError,
  createComment,
  createExportJob,
  deleteComment,
  describeApiErrorDetail,
  downloadExportJob,
  downloadValidationReport,
  fetchCommentSubscription,
  fetchComments,
  fetchDiagram,
  fetchExportJob,
  fetchValidation,
  saveDiagramXml,
  setCommentSubscription,
  simulateDiagram,
  updateComment,
  type CommentStatus,
  type DiagramComment,
  type ExportJobSummary,
  type ServerExportFormat,
  type SimulationChoices,
  type SimulationReport,
  type SimulationVariable,
  type ValidationFinding,
  type ValidationReport,
} from '../lib/api';
import { getStoredUser } from '../lib/auth';
import { blobToBase64, downloadBlob, downloadText, modelerSvg, svgToPng } from '../lib/export';
import { ExportDialog, type ExportKind } from './ExportDialog';
import { AttachmentsDialog } from './AttachmentsDialog';
import { VersionHistoryDialog } from './VersionHistoryDialog';
import { useToast } from './ToastProvider';
import { COMMENT_OVERLAY_TYPE, groupOpenComments, openCommentCount } from '../lib/comments';
import { CommentsPanel } from './CommentsPanel';
import { ProblemsPanel } from './ProblemsPanel';
import {
  summarizeFindingsByElement,
  validationBadgeText,
  validationBadgeTitle,
  validationFindingsCount,
  VALIDATION_OVERLAY_TYPE,
} from '../lib/validation';
import { clearAllPanelLayouts } from '../lib/panel-layout';
import { loadAutosaveSeconds } from '../lib/autosave';
import { loadMarkdownToolbarEnabled } from '../lib/markdown-settings';
import {
  isAnnotationNote,
  markdownToPlainText,
  readAnnotationMarkdown,
} from '../lib/annotation-markdown';
import { isSafeUrl } from '../lib/url';
import { renderAnnotationMarkdown } from '../lib/annotation-render';
import { diagramPointFromClient, overlayPointFromDiagram } from '../lib/presence';
import { usePresence } from '../hooks/usePresence';
import { useCollab } from '../hooks/useCollab';
import { useDiagramLive } from '../hooks/useLiveUpdates';
import { fragmentToXml, seedFragment, syncFragment, xmlEquivalent } from '../lib/collab';
import {
  loadDisabledStyleRules,
  loadGatewayBranchConditionOverride,
  loadValidationMode,
  loadValidationStrictOverride,
  loadValidationStyleOverride,
  type ValidationMode,
} from '../lib/validation-settings';
import {
  clearDiagramPreferences,
  loadDiagramPreferences,
  saveDiagramPreference,
  type BehaviorPreferences,
} from '../lib/diagram-preferences';
import { loadResizeDefaults } from '../lib/resize-defaults';
import {
  clearDefaultStyle,
  getDefaultStyle,
  loadStyleDefaults,
  saveStyleDefaults,
  withDefaultStyle,
  type ElementStyle,
  type StyleDefaults,
} from '../lib/style-palette';
import {
  applyExternalLabelLayout,
  applyStyleToGfx,
  readExtendedStyle,
  toStyleAttributes,
} from '../lib/style-extra';
import {
  applyAnnotationStyle,
  applyThemeToGfx,
  hasManualColor,
  manualFill,
  manualStroke,
  primaryVisualShape,
  themeById,
  type ThemeId,
} from '../lib/diagram-theme';
import {
  diagramSettingsProperties,
  readDiagramSettings,
  type CanvasTheme,
  type LegendPosition,
} from '../lib/diagram-settings';
import bsModdle from '../lib/bs-moddle.json';
import { attributeTypeForXml } from '../lib/attributes';
import { loadPortalDefaults, savePortalDefaults } from '../lib/portal-defaults';
import { loadTypePaletteEnabled } from '../lib/type-palette';
import { currentTheme, isTheme, setTheme, THEME_EVENT, type Theme } from '../lib/theme';
import {
  loadCustomTypes,
  saveCustomTypes as persistCustomTypes,
  type CustomType,
} from '../lib/custom-types';
import { customTypesModule } from '../lib/custom-palette';
import {
  CHOREO_INITIATOR_ATTR,
  CHOREO_MESSAGES_ATTR,
  CHOREO_MESSAGE_FLOWS_ATTR,
  CHOREO_PARTICIPANTS_ATTR,
  CHOREO_REGISTRY_ATTR,
  choreographyKind,
  setChoreographyContext,
  prepareForModeler,
  readChoreographyMessages,
  readChoreographyParticipantRegistry,
  readChoreographyParticipants,
  type ChoreographyMessage,
  type ChoreographyParticipant,
} from '../lib/choreography';
import { choreographyModule } from '../lib/choreography-palette';
import { choreographyRestrictionsModule } from '../lib/choreography-restrictions';
import { renderChoreographyShape, styleChoreographyConnection } from '../lib/choreography-render';
import { ChoreographyParticipantNameDialog } from './ChoreographyParticipantNameDialog';
import { ChoreographyParticipantsDialog } from './ChoreographyParticipantsDialog';
import { CustomTypesDialog } from './CustomTypesDialog';
import { isElementLocked } from '../lib/lock';
import {
  clearLocalDraft,
  readLocalDraft,
  writeLocalDraft,
  type LocalDraft,
} from '../lib/draft-store';
import { anchorPoint, closestSide, type AnchorSide } from '../lib/connection-anchors';
import { ConnectionAnchors } from './ConnectionAnchors';
import { loadCanvasMouseMode, type CanvasMouseMode } from '../lib/mouse-settings';

import { ThemeSettings } from './ThemeSettings';
import { isSubProcessType, type InspectorPatch } from '../lib/inspector';
import {
  DEFAULT_SHORTCUTS,
  EDITOR_BUILTIN_COMBOS,
  formatCombo,
  loadShortcuts,
  matchesCombo,
  normalizeCombo,
  SHORTCUT_DEFINITIONS,
  type ShortcutAction,
  type ShortcutMap,
} from '../lib/shortcuts';
import { centerOf, type TokenPoint } from '../lib/simulation-token';
import { loadSimulationManual } from '../lib/simulation-settings';
import { parseSimulationVariables } from '../lib/simulation-variables';
import { parseSimulationEvents } from '../lib/simulation-events';
import { elementIdFromMessage } from '../lib/element-message';
import { ContextMenu, type ContextMenuItem, type ContextMenuState } from './ContextMenu';
import { ReplaceMenu, type ReplaceEntry, type ReplaceMenuState } from './ReplaceMenu';
import { StageBands } from './StageBands';
import { LaneRoleStrip } from './LaneRoleStrip';
import { StageDocumentationDialog } from './StageDocumentationDialog';
import { SimulationPanel } from './SimulationPanel';
import { SimulationTokens } from './SimulationTokens';
import {
  belongsToRoot,
  collectLaneRoles,
  isHorizontalLane,
  isLaneGripPoint,
  laneGeometry,
  planLaneMove,
  type LaneGeometry,
  type LaneRole,
} from '../lib/lane-layout';
import {
  collectStagePools,
  createStage,
  hiddenStageElementIds,
  removeStage,
  resizeStageBoundary,
  stageBounds,
  stageContentRight,
  stageForPool,
  STAGE_DEFAULT_WIDTH,
  STAGE_MIN_WIDTH,
  type DiagramStage,
  type StagePool,
} from '../lib/stages';
import { PropertiesPanel } from './PropertiesPanel';
import { SettingsDialog, type DiagramMetaDraft } from './SettingsDialog';

import {
  associationRoutingModule,
  associationRoutingBehaviorModule,
  boundaryEventSettings,
  defaultShapeSize,
  isTaskShape,
  laneCommandsModule,
  lockModule,
  refreshResizeHandles,
  resizeAnchorModule,
  resizePermissions,
  resizeModule,
  resizableOutlineModule,
  rotatedFrameAngle,
  compensateRotatedBounds,
  keepsSquareFrame,
  squareResizeBounds,
  syncRotatedOutline,
  syncRotatedResizers,
  syncLaneResizeBands,
  showLaneResizePreview,
  clearLaneResizePreview,
  boundaryEventPosition,
  resizeRawBounds,
  AUTOSAVE_DEBOUNCE_MS,
  LOCAL_DRAFT_DEBOUNCE_MS,
  LINK_OVERLAY_TYPE,
  type BpmnReplaceLike,
  type ClipboardLike,
  type CommandStackLike,
  type CopyPasteLike,
  type DiProperties,
  type DirectEditingLike,
  type EditorActionsLike,
  type MinimapLike,
  type ModdleLike,
  type OverlaysLike,
  type ReplaceMenuProviderLike,
  type SaveState,
  type StageDragState,
} from './editor/editor-modules';
import { EditorFormatToolbar, EditorToolbar } from './editor/EditorToolbar';
import { SaveBadge } from './editor/SaveBadge';
import {
  findDefinitions,
  findElementAt,
  normalizeImportedAssociations,
  normalizeImportedLaneBounds,
  pasteTargetAt,
  rebuildPalette,
  reparentPastedShapes,
  replaceEntryList,
  saveXmlForStorage,
  sendPoolsBehindElements,
  shapeBounds,
  syncFrameBackgrounds,
  toInspector,
  unknownCustomTypeIds,
  writeChoreographyAttrs,
} from './editor/element-helpers';
import {
  installViewportCulling,
  type AutoPlaceLike,
  type CanvasLike,
  type ContextPadLike,
  type DiagramElement,
  type EditorEvent,
  type ElementFactoryLike,
  type ElementRegistryLike,
  type EventBusLike,
  type LayouterLike,
  type ModelingLike,
  type ModdleProperty,
  type SelectionLike,
} from './editor/editor-types';
import { t } from '../lib/i18n';
import { bpmnI18nModule } from '../lib/bpmn-i18n';

interface LaneDropPreview {
  laneId: string;
  targetId: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
}

function sameLaneDropPreview(a: LaneDropPreview | null, b: LaneDropPreview | null): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return (
    a.laneId === b.laneId &&
    a.targetId === b.targetId &&
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height
  );
}

export function DiagramEditor({
  diagramId,
  ownerId,
  initialXml,
  initialEtag,
  focusElementId,
  settingsOpen,
  validateSignal,
  onCheck,
  onSettingsOpen,
  onSettingsClose,
  metaDraft,
  metaSaving,
  metaError,
  onMetaChange,
  onMetaSave,
  headerActions,
}: {
  diagramId: string;
  ownerId: string | null;
  initialXml: string;
  initialEtag: string | null;
  /** Элемент из ссылки `/d/{id}?element={elementId}`: выбрать и показать. */
  focusElementId?: string | null;
  settingsOpen: boolean;
  validateSignal: number;
  onCheck: () => void;
  onSettingsOpen: () => void;
  onSettingsClose: () => void;
  metaDraft: DiagramMetaDraft;
  metaSaving: boolean;
  metaError: string | null;
  onMetaChange: (patch: Partial<DiagramMetaDraft>) => void;
  onMetaSave: () => void;
  /** Контейнер в шапке страницы для кнопок сохранения и экспорта. */
  headerActions?: HTMLElement | null;
}) {
  const storedUser = getStoredUser();
  // В локальном режиме без входа владелец — анонимный администратор `local`.
  const localAnonymous = storedUser === null && ownerId === 'local';
  const currentUserId = storedUser?.id ?? (localAnonymous ? 'local' : null);
  const isAdmin = storedUser?.is_admin ?? localAnonymous;
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const paletteRailRef = useRef<HTMLDivElement | null>(null);
  const { notify } = useToast();
  const modelerRef = useRef<Modeler | null>(null);
  const etagRef = useRef<string | null>(initialEtag);
  const selectedRef = useRef<DiagramElement | null>(null);
  const focusAppliedRef = useRef<string | null>(null);
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  const serverTimerRef = useRef<number | null>(null);
  const localTimerRef = useRef<number | null>(null);
  const lastServerSaveRef = useRef(0);
  const shortcutsRef = useRef<ShortcutMap>(DEFAULT_SHORTCUTS);
  const overlayOpenRef = useRef(false);

  const [ready, setReady] = useState(false);
  // 4.3: присутствие подключается после загрузки схемы, чтобы не занимать
  // сокет при ошибке чтения и не висеть в закрытой вкладке.
  const presence = usePresence(diagramId, ready);
  // 4.4: общий CRDT-документ подключается тоже после загрузки схемы.
  const collab = useCollab(diagramId, ready);
  const collabActiveRef = useRef(false);
  const collabStoreRef = useRef<(() => Promise<void>) | null>(null);
  // Загрузка могла починить старую геометрию (дорожки, диагональные связи).
  // Эти миграции нужно перенести в CRDT, иначе серверная версия их затрёт.
  const localNormalizedRef = useRef(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [save, setSave] = useState<SaveState>({ kind: 'saved' });
  const [selected, setSelected] = useState<DiagramElement | null>(null);
  const [revision, setRevision] = useState(0);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [replaceMenu, setReplaceMenu] = useState<ReplaceMenuState | null>(null);
  const [replaceInline, setReplaceInline] = useState(false);
  // Пер-схемные переопределения: схема без переопределения следует за
  // глобальными настройками из раздела «Настройки».
  const [preferences, setPreferences] = useState<BehaviorPreferences>(() =>
    loadDiagramPreferences(diagramId),
  );
  const [typePaletteEnabled, setTypePaletteEnabled] = useState<boolean>(
    () => preferences.typePalette ?? loadTypePaletteEnabled(),
  );
  const [shortcuts] = useState<ShortcutMap>(() => loadShortcuts());
  const [autosaveSeconds, setAutosaveSeconds] = useState<number>(
    () => preferences.autosaveSeconds ?? loadAutosaveSeconds(),
  );
  const [markdownToolbar, setMarkdownToolbar] = useState<boolean>(
    () => preferences.markdownToolbar ?? loadMarkdownToolbarEnabled(),
  );
  const [styleDefaults, setStyleDefaults] = useState<StyleDefaults>(() => loadStyleDefaults());
  const styleDefaultsRef = useRef(styleDefaults);
  styleDefaultsRef.current = styleDefaults;
  const [themeId, setThemeId] = useState<ThemeId>(() => loadPortalDefaults().theme);
  const themeRef = useRef(themeId);
  themeRef.current = themeId;
  //: Тема, которой открываются схемы без собственного `bs:theme` (1.9.3).
  const [defaultTheme, setDefaultTheme] = useState<'colored' | 'mono'>(() => {
    const theme = loadPortalDefaults().theme;
    return theme === 'colored' ? 'colored' : 'mono';
  });
  const defaultThemeRef = useRef(defaultTheme);
  defaultThemeRef.current = defaultTheme;
  // Фон холста следует теме интерфейса: тёмная тема — тёмный холст.
  const [canvasTheme, setCanvasTheme] = useState<CanvasTheme>(() => currentTheme());
  const resizeDefaultsRef = useRef(loadResizeDefaults());
  const [resizeSettings, setResizeSettings] = useState(() => ({ ...resizeDefaultsRef.current }));

  // `markerComments` — открытые ветки для маркеров на холсте, `comments` —
  // текущая страница выбранной ветки с учётом фильтров (4.6).
  const [comments, setComments] = useState<DiagramComment[]>([]);
  const [markerComments, setMarkerComments] = useState<DiagramComment[]>([]);
  const [commentsTotal, setCommentsTotal] = useState(0);
  const [commentsStatus, setCommentsStatus] = useState<CommentStatus>('all');
  const [commentsOnlyMine, setCommentsOnlyMine] = useState(false);
  const [commentsLoadingMore, setCommentsLoadingMore] = useState(false);
  const [commentSubscription, setThreadSubscribed] = useState<boolean | null>(null);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [commentsBusy, setCommentsBusy] = useState(false);
  const [commentsError, setCommentsError] = useState<string | null>(null);
  const [warningsOpen, setWarningsOpen] = useState(true);
  const [problemsOpen, setProblemsOpen] = useState(false);
  const problemsOpenRef = useRef(problemsOpen);
  problemsOpenRef.current = problemsOpen;
  const [highlightedFinding, setHighlightedFinding] = useState<ValidationFinding | null>(null);
  const [autoLayout, setAutoLayout] = useState(false);
  const [validation, setValidation] = useState<ValidationReport | null>(null);
  const [validationBusy, setValidationBusy] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [validationNonce, setValidationNonce] = useState(0);
  const [reportDownloading, setReportDownloading] = useState(false);
  const lastValidationNonceRef = useRef(0);
  const [validationMode, setValidationMode] = useState<ValidationMode>(
    () => preferences.validationMode ?? loadValidationMode(),
  );
  const validationModeRef = useRef(validationMode);
  validationModeRef.current = validationMode;
  const validationCount = validationFindingsCount(validation);
  const validationState =
    validationBusy || save.kind === 'saving'
      ? 'checking'
      : save.kind !== 'saved'
        ? 'stale'
        : validationError
          ? 'error'
          : validation
            ? 'current'
            : 'idle';
  const validationStatusLabel =
    validationState === 'checking'
      ? t('Проверяется…')
      : validationState === 'stale'
        ? t('Устарело')
        : validationState === 'error'
          ? t('Ошибка проверки')
          : validationState === 'current'
            ? t('Актуально')
            : t('Не проверялось');
  const validationSummaryTitle = validation
    ? t('Ошибки: {0}; предупреждения: {1}; рекомендации: {2}', {
        0: validation.summary.errors,
        1: validation.summary.warnings,
        2: validation.summary.infos,
      })
    : undefined;
  const [mouseMode, setMouseMode] = useState<CanvasMouseMode>(
    () => preferences.mouseMode ?? loadCanvasMouseMode(),
  );
  const mouseModeRef = useRef(mouseMode);
  mouseModeRef.current = mouseMode;
  const [marquee, setMarquee] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const suppressSelectionClickRef = useRef(false);
  const [anchorEditor, setAnchorEditor] = useState<{
    connection: DiagramElement;
    source: AnchorSide;
    target: AnchorSide;
  } | null>(null);
  const [stages, setStages] = useState<DiagramStage[]>([]);
  const [stagePools, setStagePools] = useState<StagePool[]>([]);
  const [laneRoles, setLaneRoles] = useState<LaneRole[]>([]);
  const [laneDropPreview, setLaneDropPreview] = useState<LaneDropPreview | null>(null);
  const [docsStage, setDocsStage] = useState<DiagramStage | null>(null);
  const [simulationOpen, setSimulationOpen] = useState(false);
  const [simulation, setSimulation] = useState<SimulationReport | null>(null);
  const [simulationChoices, setSimulationChoices] = useState<SimulationChoices>({});
  const [simulationRunId, setSimulationRunId] = useState(0);
  const [simulationIndex, setSimulationIndex] = useState(0);
  const [simulationBranchIndex, setSimulationBranchIndex] = useState(0);
  const [simulationPlaying, setSimulationPlaying] = useState(false);
  const [simulationSpeed, setSimulationSpeed] = useState(1);
  const [simulationBusy, setSimulationBusy] = useState(false);
  const [simulationError, setSimulationError] = useState<string | null>(null);
  const [simulationVariablesText, setSimulationVariablesText] = useState('');
  const [simulationEventsText, setSimulationEventsText] = useState('');
  const [simulationHeatmap, setSimulationHeatmap] = useState(false);
  const [simulationManual, setSimulationManual] = useState(() => loadSimulationManual());
  const simulationAbortRef = useRef<AbortController | null>(null);
  const [viewbox, setViewbox] = useState({ x: 0, y: 0, width: 0, height: 0, scale: 1 });
  const stageDragRef = useRef<StageDragState | null>(null);
  const frameBackgroundsRafRef = useRef<number | null>(null);
  const annotationMarkdownSyncRef = useRef<string | null>(null);

  const scheduleFrameBackgrounds = (modeler: Modeler) => {
    if (frameBackgroundsRafRef.current !== null) {
      return;
    }
    frameBackgroundsRafRef.current = window.requestAnimationFrame(() => {
      frameBackgroundsRafRef.current = null;
      syncFrameBackgrounds(modeler);
    });
  };

  const applyAllStyles = (modeler: Modeler) => {
    const registry = modeler.get<ElementRegistryLike>('elementRegistry');
    const theme = themeById(themeRef.current);
    for (const element of registry.getAll()) {
      const gfx = registry.getGraphics(element);
      if (gfx) {
        gfx.dataset['locked'] = isElementLocked(element.di) ? 'true' : '';
        if (element.businessObject.$type === 'bpmn:TextAnnotation') {
          gfx.classList.toggle('bs-note', isAnnotationNote(element.businessObject));
        } else {
          gfx.classList.remove('bs-note');
        }
      }
      const businessObject = element.businessObject as {
        $type?: string;
        cancelActivity?: boolean;
        triggeredByEvent?: boolean;
      };
      applyStyleToGfx(gfx, element.di, element.type, {
        boundaryInterrupting:
          businessObject.$type === 'bpmn:BoundaryEvent'
            ? businessObject.cancelActivity !== false
            : undefined,
        eventSubProcess:
          businessObject.$type === 'bpmn:SubProcess' && businessObject.triggeredByEvent === true
            ? true
            : undefined,
      });
      renderChoreographyShape(gfx, element);
      styleChoreographyConnection(gfx, element.businessObject);
      if (element.businessObject.$type === 'bpmn:TextAnnotation') {
        const annotationStyle = readExtendedStyle(element.di);
        renderAnnotationMarkdown(
          gfx,
          readAnnotationMarkdown(element.businessObject),
          element.x === undefined ||
            element.y === undefined ||
            element.width === undefined ||
            element.height === undefined
            ? undefined
            : {
                x: element.x,
                y: element.y,
                width: element.width,
                height: element.height,
              },
          {
            fontFamily: annotationStyle.fontFamily || undefined,
            fontSize: Number.parseFloat(annotationStyle.fontSize) || undefined,
            color: annotationStyle.fontColor || undefined,
            bold: annotationStyle.isBold,
            italic: annotationStyle.isItalic,
          },
        );
      }
      const ownerStyle =
        element.type === 'label' ? readExtendedStyle(element.labelTarget?.di) : undefined;
      applyExternalLabelLayout(
        gfx,
        element,
        ownerStyle?.textAlign ?? '',
        ownerStyle?.textDirection ?? '',
        ownerStyle?.textVerticalAlign ?? '',
      );
      if (hasManualColor(element.di)) {
        // Ручной цвет важнее темы: переносим его в inline-стиль поверх возможного оверрайда.
        const fill = manualFill(element.di);
        const stroke = manualStroke(element.di);
        if (element.businessObject.$type === 'bpmn:TextAnnotation') {
          // У аннотации красим фон и скобку отдельно, не превращая её в квадрат.
          applyAnnotationStyle(gfx, { fill, stroke });
        } else {
          const visual = gfx?.querySelector<SVGGElement>('.djs-visual');
          const primary = visual ? primaryVisualShape(visual) : null;
          if (primary) {
            if (fill) {
              primary.style.fill = fill;
            }
            if (stroke) {
              primary.style.stroke = stroke;
            }
          }
        }
      } else {
        applyThemeToGfx(gfx, element.businessObject.$type, theme, {
          strokeWidth: readExtendedStyle(element.di).strokeWidth,
        });
      }
    }
    sendPoolsBehindElements(modeler);
    syncFrameBackgrounds(modeler);
    const selectedElement = modeler.get<SelectionLike>('selection').get()[0];
    syncRotatedResizers(selectedElement, modeler.get<CanvasLike>('canvas').getLayer('resizers'));
    syncLaneResizeBands(
      modeler,
      selectedElement,
      modeler.get<CanvasLike>('canvas').getLayer('resizers'),
    );
  };

  const applyDefaultStyle = (element: DiagramElement | undefined, modeler: Modeler) => {
    if (!element || element.type.endsWith('Label')) {
      return;
    }
    const style = getDefaultStyle(styleDefaultsRef.current, element.businessObject.$type);
    if (!style || (!style.fill && !style.stroke)) {
      return;
    }
    // Не перекрашиваем то, что пришло с собственным цветом (копии, вставка).
    if (hasManualColor(element.di)) {
      return;
    }
    // setColor — отдельная команда: выполняем после завершения создания элемента.
    window.setTimeout(() => {
      modeler.get<ModelingLike>('modeling').setColor([element], style);
    }, 0);
  };
  const [exportOpen, setExportOpen] = useState(() => {
    if (typeof window === 'undefined') {
      return false;
    }
    return new URLSearchParams(window.location.search).get('export') === '1';
  });
  const [historyOpen, setHistoryOpen] = useState(false);
  const [attachmentsOpen, setAttachmentsOpen] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportJob, setExportJob] = useState<ExportJobSummary | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [themeOpen, setThemeOpen] = useState(false);
  const [customTypesOpen, setCustomTypesOpen] = useState(false);
  const [participantsOpen, setParticipantsOpen] = useState(false);
  const [participantEditor, setParticipantEditor] = useState<ChoreographyParticipant | null>(null);
  // Редактор работает в одном из двух режимов: процесс или хореография.
  const [choreographyDiagram, setChoreographyDiagram] = useState(false);
  const [customTypes, setCustomTypes] = useState<CustomType[]>(() => loadCustomTypes());

  const [minimapOpen, setMinimapOpen] = useState(false);
  // На широком экране свойства открыты сразу; на узком — свёрнуты в корешок.
  const [inspectorOpen, setInspectorOpen] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(min-width: 1200px)').matches,
  );
  const [draft, setDraft] = useState<LocalDraft | null>(null);
  const [draftWarning, setDraftWarning] = useState<string | null>(null);
  const saveInFlightRef = useRef(false);
  const pendingSaveRef = useRef(false);

  // При сужении окна панель свойств сворачивается сама, а не исчезает.
  useEffect(() => {
    const query = window.matchMedia('(min-width: 1200px)');
    const onChange = (event: MediaQueryListEvent) => {
      if (!event.matches) {
        setInspectorOpen(false);
      }
    };
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  const persistRef = useRef<() => Promise<void>>(async () => {});
  const saveAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    let cancelled = false;
    void readLocalDraft(diagramId).then((stored) => {
      if (!cancelled && stored && stored.xml !== initialXml) {
        setDraft(stored);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [diagramId, initialXml]);

  shortcutsRef.current = shortcuts;
  overlayOpenRef.current =
    settingsOpen ||
    exportOpen ||
    historyOpen ||
    attachmentsOpen ||
    themeOpen ||
    customTypesOpen ||
    menu !== null;

  // Переопределение пишется только когда значение отличается от глобального:
  // так схема продолжает следовать за настройками платформы.
  const writePreference = <K extends keyof BehaviorPreferences>(
    key: K,
    value: BehaviorPreferences[K],
    globalValue: BehaviorPreferences[K],
  ) => {
    const next = { ...preferences };
    if (value === globalValue) {
      delete next[key];
      saveDiagramPreference(diagramId, key, undefined);
    } else {
      next[key] = value;
      saveDiagramPreference(diagramId, key, value);
    }
    setPreferences(next);
  };

  const resetPreferences = () => {
    clearDiagramPreferences(diagramId);
    setPreferences({});
    setAutosaveSeconds(loadAutosaveSeconds());
    setValidationMode(loadValidationMode());
    setMarkdownToolbar(loadMarkdownToolbarEnabled());
    setTypePaletteEnabled(loadTypePaletteEnabled());
    setMouseMode(loadCanvasMouseMode());
    setReplaceMenu(null);
  };

  // Двойной клик по дорожке участника на холсте открывает переименование.
  // Слушаем на window, а не на самой полосе: bpmn-js перерисовывает фигуру
  // после первого клика, и обработчик на пересозданном SVG-узле терялся бы.
  useEffect(() => {
    const onDoubleClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) {
        return;
      }
      if (target.closest('input, textarea, select, [contenteditable="true"]')) {
        return;
      }
      const node = target.closest('[data-element-id]');
      const id = node?.getAttribute('data-element-id');
      const modeler = modelerRef.current;
      if (!node || !id || !modeler) {
        return;
      }
      const element = modeler.get<ElementRegistryLike>('elementRegistry').get(id);
      if (!element || !choreographyKind(element.businessObject)) {
        return;
      }
      const participants = readChoreographyParticipants(element.businessObject);
      if (participants.length === 0) {
        return;
      }
      const box = node.getBoundingClientRect();
      if (box.height <= 0) {
        return;
      }
      const relativeY = (event.clientY - box.top) / box.height;
      const band = relativeY < 0.3 ? participants[0] : relativeY > 0.7 ? participants[1] : null;
      if (!band) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const definitionsNode = findDefinitions(modeler);
      const participant =
        readChoreographyParticipantRegistry(definitionsNode).find((item) => item.id === band.id) ??
        band;
      setParticipantEditor(participant);
    };
    window.addEventListener('dblclick', onDoubleClick, true);
    return () => window.removeEventListener('dblclick', onDoubleClick, true);
  }, []);

  // Импорт чужого состояния перерисовывает холст в обход commandStack:
  // стили темы восстанавливаем через ref, чтобы эффект не зависел от рендера.
  const applyAllStylesRef = useRef(applyAllStyles);
  applyAllStylesRef.current = applyAllStyles;

  const persist = useCallback(async () => {
    const modeler = modelerRef.current;
    if (!modeler) {
      return;
    }
    if (saveInFlightRef.current) {
      // Правка во время PUT не должна запускать второй запрос с тем же ETag.
      pendingSaveRef.current = true;
      return;
    }
    if (serverTimerRef.current !== null) {
      window.clearTimeout(serverTimerRef.current);
      serverTimerRef.current = null;
    }
    saveInFlightRef.current = true;
    setSave({ kind: 'saving' });
    const controller = new AbortController();
    saveAbortRef.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 20_000);
    try {
      const result = await saveXmlForStorage(modeler, true);
      if (!result.xml) {
        throw new Error(t('bpmn-js вернул пустой XML'));
      }
      let saved: { etag: string; version_id: string };
      try {
        saved = await saveDiagramXml(diagramId, result.xml, etagRef.current, controller.signal);
      } catch (error) {
        const detail = error instanceof ApiError ? error.detail : undefined;
        const collabActive =
          error instanceof ApiError &&
          error.status === 409 &&
          (detail as { detail?: { code?: string } } | undefined)?.detail?.code === 'CollabActive';
        if (collabActive) {
          // 4.4/4.7: пока комната открыта, PUT запрещён. Сохраняем XML в CRDT,
          // сервер материализует версию сам через 0.8 с. Ранний Ctrl+S мог
          // прийти до первичной синхронизации — ждём появления store.
          let store = collabStoreRef.current;
          for (let attempt = 0; attempt < 30 && !store; attempt += 1) {
            await new Promise((resolve) => window.setTimeout(resolve, 100));
            store = collabStoreRef.current;
          }
          if (!store) {
            throw error;
          }
          await store();
          await clearLocalDraft(diagramId);
          setDraft(null);
          setDraftWarning(null);
          setSave({ kind: 'saved' });
          return;
        }
        if (!collabActiveRef.current || !(error instanceof ApiError) || error.status !== 409) {
          throw error;
        }
        // Пока шёл PUT, версию сохранил сервер или другой редактор. Наш XML —
        // сходящееся состояние комнаты, поэтому повторяем с актуальным ETag.
        const meta = await fetchDiagram(diagramId, controller.signal);
        if (!meta.etag) {
          throw error;
        }
        etagRef.current = meta.etag;
        saved = await saveDiagramXml(diagramId, result.xml, meta.etag, controller.signal);
      }
      etagRef.current = saved.etag;
      lastServerSaveRef.current = Date.now();
      await clearLocalDraft(diagramId);
      setDraft(null);
      setDraftWarning(null);
      setSave({ kind: 'saved' });
    } catch (error) {
      const message =
        error instanceof DOMException && error.name === 'AbortError'
          ? t('сохранение не уложилось в 20 секунд: проверьте сеть')
          : error instanceof ApiError && error.status === 409
            ? t('диаграмму изменил кто-то другой: обновите страницу')
            : error instanceof ApiError && error.status === 428
              ? t('сервер требует подтвердить версию диаграммы: обновите страницу')
              : error instanceof ApiError
                ? [error.message, describeApiErrorDetail(error.detail)].filter(Boolean).join(': ')
                : error instanceof Error
                  ? error.message
                  : t('не удалось сохранить');
      setSave({ kind: 'error', message });
      notify('error', t('Сохранение не удалось: {0}', { 0: message }));
    } finally {
      window.clearTimeout(timeout);
      if (saveAbortRef.current === controller) {
        saveAbortRef.current = null;
      }
      saveInFlightRef.current = false;
      if (pendingSaveRef.current) {
        pendingSaveRef.current = false;
        window.setTimeout(() => void persistRef.current(), 0);
      }
    }
  }, [diagramId, notify]);
  persistRef.current = persist;

  const closeExport = () => {
    setExportOpen(false);
    if (typeof window === 'undefined') {
      return;
    }
    const url = new URL(window.location.href);
    if (url.searchParams.has('export')) {
      url.searchParams.delete('export');
      window.history.replaceState(
        window.history.state,
        '',
        `${url.pathname}${url.search}${url.hash}`,
      );
    }
  };

  const runExport = async (
    kind: ExportKind,
    options: { page: 'A4' | 'A3'; orientation: 'portrait' | 'landscape' },
  ) => {
    const modeler = modelerRef.current;
    if (!modeler || exportBusy) {
      return;
    }
    setExportBusy(true);
    setExportProgress(0);
    setExportJob(null);
    setExportError(null);
    const stem = `bpmn-${diagramId.slice(0, 8)}`;
    const done = (label: string) => notify('success', t('Экспорт {0} готов', { 0: label }));
    try {
      const xmlResult = await saveXmlForStorage(modeler, true);
      if (!xmlResult.xml) {
        throw new Error(t('bpmn-js вернул пустой XML'));
      }
      const xml = xmlResult.xml;

      if (kind === 'bpmn') {
        downloadText(xml, `${stem}.bpmn`, 'application/xml');
        done('BPMN XML');
        return;
      }
      if (kind === 'svg') {
        downloadText(await modelerSvg(modeler), `${stem}.svg`, 'image/svg+xml');
        done('SVG');
        return;
      }
      if (kind === 'png1x' || kind === 'png2x' || kind === 'png4x') {
        const scale = kind === 'png1x' ? 1 : kind === 'png2x' ? 2 : 4;
        downloadBlob(await svgToPng(await modelerSvg(modeler), scale), `${stem}.png`);
        done(`PNG ${scale}×`);
        return;
      }

      const format: ServerExportFormat = kind;
      let created: ExportJobSummary;
      if (kind === 'pdf') {
        const svg = await modelerSvg(modeler);
        const png = await svgToPng(svg, 2);
        created = await createExportJob(diagramId, 'pdf', xml, {
          svg,
          pngBase64: await blobToBase64(png),
          page: options.page,
          orientation: options.orientation,
        });
      } else {
        created = await createExportJob(diagramId, format, xml);
      }

      let current = created;
      setExportJob(current);
      setExportProgress(current.progress);
      while (current.status === 'queued' || current.status === 'running') {
        await new Promise((resolve) => window.setTimeout(resolve, 300));
        current = await fetchExportJob(diagramId, current.id);
        setExportJob(current);
        setExportProgress(current.progress);
      }
      if (current.status === 'failed') {
        throw new Error(current.error || t('задание экспорта завершилось ошибкой'));
      }

      const blob = await downloadExportJob(diagramId, current.id);
      downloadBlob(blob, `${stem}.${format}`);
      done(format.toUpperCase());
    } catch (error) {
      const message = error instanceof Error ? error.message : t('не удалось экспортировать');
      setExportError(message);
      notify('error', t('Экспорт не удался: {0}', { 0: message }));
    } finally {
      setExportBusy(false);
      setExportProgress(0);
    }
  };

  const downloadHistoryJob = async (item: ExportJobSummary) => {
    try {
      const blob = await downloadExportJob(diagramId, item.id);
      downloadBlob(blob, `bpmn-${diagramId.slice(0, 8)}.${item.format}`);
      notify('success', t('Экспорт {0} скачан', { 0: item.format.toUpperCase() }));
    } catch (error) {
      const message = error instanceof Error ? error.message : t('не удалось скачать файл');
      notify('error', t('Скачивание не удалось: {0}', { 0: message }));
    }
  };

  const scheduleServerSave = useCallback(() => {
    if (serverTimerRef.current !== null) {
      return;
    }
    const sinceLastSave = Date.now() - lastServerSaveRef.current;
    const interval = autosaveSeconds * 1000;
    const delay = Math.max(AUTOSAVE_DEBOUNCE_MS, interval - sinceLastSave);
    serverTimerRef.current = window.setTimeout(() => {
      serverTimerRef.current = null;
      void persist();
    }, delay);
  }, [autosaveSeconds, persist]);

  const scheduleLocalDraft = useCallback(() => {
    const modeler = modelerRef.current;
    if (!modeler) {
      return;
    }
    if (localTimerRef.current !== null) {
      window.clearTimeout(localTimerRef.current);
    }
    const scheduledAt = Date.now();
    localTimerRef.current = window.setTimeout(() => {
      localTimerRef.current = null;
      void saveXmlForStorage(modeler, false).then((result) => {
        // За время снимка могло пройти ручное сохранение: его черновик не нужен,
        // иначе после перезагрузки появится баннер «найден локальный черновик».
        if (result.xml && lastServerSaveRef.current <= scheduledAt) {
          void writeLocalDraft(diagramId, {
            xml: result.xml,
            savedAt: Date.now(),
            etag: etagRef.current,
          }).then((outcome) => {
            if (outcome === 'failed') {
              const message = t(
                'не удалось сохранить локальный черновик — проверьте квоту браузера',
              );
              setDraftWarning(message);
              notify('error', message);
            } else {
              setDraftWarning(null);
            }
          });
        }
      });
    }, LOCAL_DRAFT_DEBOUNCE_MS);
  }, [diagramId, notify]);

  // Тема и позиция легенды хранятся в документе (1.3.5) как `bs:*` на
  // `bpmn:definitions`. Пишем в `$attrs`: так bpmn-js сериализует чужие
  // атрибуты, не меняя корневой тег (моддл-расширение на Definitions ломает
  // сериализацию: тэг становится `bpmn:Definitions` и XSD отклоняет файл).
  const writeDiagramSettings = (settings: {
    theme?: ThemeId;
    legend?: LegendPosition;
    canvas?: CanvasTheme;
    stages?: DiagramStage[];
    resizeTasks?: boolean;
    resizeOthers?: boolean;
    compactBoundaryEvents?: boolean;
  }) => {
    const modeler = modelerRef.current;
    const definitions = modeler ? findDefinitions(modeler) : undefined;
    if (!modeler || !definitions) {
      return;
    }
    const attrs = (definitions.$attrs ??= {});
    // Обёртка get/set позволяет провести запись через стек команд:
    // тема и позиция легенды отменяются вместе с остальными действиями.
    const target = {
      get: (name: string) => attrs[name],
      set: (name: string, value?: string) => {
        if (value === undefined) {
          delete attrs[name];
        } else {
          attrs[name] = value;
        }
      },
    };
    const properties: Record<string, string | undefined> = {};
    for (const [key, value] of Object.entries(
      diagramSettingsProperties(settings, resizeDefaultsRef.current),
    )) {
      properties[`bs:${key}`] = value;
    }
    modeler.get<CommandStackLike>('commandStack').execute('element.updateModdleProperties', {
      element: modeler.get<CanvasLike>('canvas').getRootElement(),
      moddleElement: target,
      properties,
    });
  };

  const updateTheme = (next: ThemeId) => {
    setThemeId(next);
    themeRef.current = next;
    writeDiagramSettings({ theme: next });
  };

  const updateDefaultTheme = (next: 'colored' | 'mono') => {
    savePortalDefaults({ ...loadPortalDefaults(), theme: next });
    setDefaultTheme(next);
    defaultThemeRef.current = next;
    const modeler = modelerRef.current;
    if (!modeler) {
      return;
    }
    // Если у схемы своей темы нет, она должна сразу следовать новой настройке.
    const stored = readDiagramSettings(findDefinitions(modeler), resizeDefaultsRef.current);
    if (stored.theme === null) {
      setThemeId(next);
      themeRef.current = next;
      applyAllStyles(modeler);
    }
  };

  const updateCanvasTheme = (next: CanvasTheme) => {
    if (currentTheme() === next) {
      setCanvasTheme(next);
      writeDiagramSettings({ canvas: next });
      return;
    }
    // Смена холста переключает тему целиком; подписчик ниже обновит состояние.
    setTheme(next);
  };

  useEffect(() => {
    const onThemeChange = (event: Event) => {
      const theme = (event as CustomEvent<Theme>).detail;
      if (!isTheme(theme)) {
        return;
      }
      setCanvasTheme(theme);
      writeDiagramSettings({ canvas: theme });
    };
    window.addEventListener(THEME_EVENT, onThemeChange);
    return () => window.removeEventListener(THEME_EVENT, onThemeChange);
  });

  const updateResizeSettings = (patch: {
    tasks?: boolean;
    others?: boolean;
    compactBoundaryEvents?: boolean;
  }) => {
    const next = { ...resizeSettings, ...patch };
    setResizeSettings(next);
    resizePermissions.tasks = next.tasks;
    resizePermissions.others = next.others;
    boundaryEventSettings.compact = next.compactBoundaryEvents;
    writeDiagramSettings({
      resizeTasks: next.tasks,
      resizeOthers: next.others,
      compactBoundaryEvents: next.compactBoundaryEvents,
    });
    const modeler = modelerRef.current;
    if (modeler) {
      refreshResizeHandles(modeler);
    }
  };

  const simulationEvents = useMemo(
    () => parseSimulationEvents(simulationEventsText),
    [simulationEventsText],
  );

  const runSimulation = useCallback(
    async (
      choices: SimulationChoices = {},
      variables: Record<string, SimulationVariable> = {},
      options: { keepPosition?: boolean } = {},
    ) => {
      const keepPosition = options.keepPosition === true;
      simulationAbortRef.current?.abort();
      const controller = new AbortController();
      simulationAbortRef.current = controller;
      setSimulationBusy(true);
      setSimulationError(null);
      setSimulationChoices(choices);
      if (!keepPosition) {
        setSimulationPlaying(false);
      }
      try {
        const report = await simulateDiagram(
          diagramId,
          variables,
          choices,
          controller.signal,
          simulationManual,
          1,
          simulationEvents.events,
        );
        setSimulation(report);
        if (keepPosition) {
          // Ручной выбор ветки дописывает прогон с того же шага: токен не прыгает в начало.
          setSimulationIndex((current) => Math.min(current, Math.max(0, report.steps.length - 1)));
        } else {
          setSimulationIndex(0);
          setSimulationRunId((value) => value + 1);
        }
      } catch (error) {
        if (controller.signal.aborted) {
          return;
        }
        setSimulation(null);
        const detail = error instanceof ApiError ? error.detail : undefined;
        const nested =
          detail && typeof detail === 'object' && 'detail' in detail
            ? (detail as { detail?: { message?: string } }).detail
            : undefined;
        setSimulationError(
          nested?.message ?? (error instanceof Error ? error.message : t('симуляция не удалась')),
        );
      } finally {
        if (!controller.signal.aborted) {
          setSimulationBusy(false);
        }
      }
    },
    [diagramId, simulationEvents.events, simulationManual],
  );

  // Переменные процесса задаются по строке «имя = значение» перед прогоном.
  const simulationVariables = useMemo(
    () => parseSimulationVariables(simulationVariablesText),
    [simulationVariablesText],
  );

  // Ветка, которую не определить по условию, выбирается вручную в панели.
  const chooseSimulationBranch = useCallback(
    (flowIds: string[]) => {
      const decision = simulation?.decision;
      if (!decision || flowIds.length === 0) {
        return;
      }
      const value = flowIds.length === 1 ? (flowIds[0] ?? decision.node_id) : flowIds;
      void runSimulation(
        { ...simulationChoices, [decision.node_id]: value },
        simulationVariables.variables,
        { keepPosition: true },
      );
    },
    [runSimulation, simulation?.decision, simulationChoices, simulationVariables.variables],
  );

  useEffect(() => {
    setSimulationBranchIndex(0);
  }, [simulation?.decision]);

  // Управление симуляцией с клавиатуры: пробел — пуск/пауза, стрелки —
  // шаг по журналу, вверх/вниз — выбор ветки, Enter — подтверждение.
  useEffect(() => {
    if (!simulationOpen) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (overlayOpenRef.current) {
        return;
      }
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const reserved = new Set(
        Object.values(shortcutsRef.current)
          .map((combo) => normalizeCombo(combo))
          .filter((combo): combo is string => combo !== null),
      );
      // Внутри панели симуляции и на её кнопке-переключателе пробел и Enter
      // управляют прогоном, а не нажимают попавшую в фокус кнопку: иначе
      // переключатель закрывает панель вместо пуска или выбора ветки.
      const focusControl = target instanceof Element ? target.closest('button, a') : null;
      const interactive =
        focusControl !== null &&
        !focusControl.closest('.simulation-panel') &&
        !focusControl.matches('[data-simulation-toggle]');
      const steps = simulation?.steps ?? [];
      const decision = simulation?.decision;
      let handled = false;

      if (event.key === ' ' || event.key === 'Spacebar') {
        if (reserved.has('space') || steps.length === 0) {
          return;
        }
        handled = true;
        if (simulationIndex >= steps.length - 1) {
          setSimulationIndex(0);
          setSimulationPlaying(true);
        } else {
          setSimulationPlaying((value) => !value);
        }
      } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        if (steps.length === 0) {
          return;
        }
        handled = true;
        setSimulationPlaying(false);
        const delta = event.key === 'ArrowRight' ? 1 : -1;
        setSimulationIndex((value) => Math.max(0, Math.min(steps.length - 1, value + delta)));
      } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && decision) {
        handled = true;
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        setSimulationBranchIndex((value) => {
          const size = decision.branches.length;
          return (value + delta + size) % size;
        });
      } else if (event.key === 'Enter' && decision && !interactive) {
        handled = true;
        const branch = decision.branches[simulationBranchIndex] ?? decision.branches[0];
        if (branch) {
          chooseSimulationBranch([branch.flow_id]);
        }
      } else if (event.key === 'Enter' && focusControl?.matches('[data-simulation-toggle]')) {
        // Enter на кнопке-переключателе не должен закрывать панель: выбор
        // ветки подтверждается выше, а без выбора клавиша просто не работает.
        handled = true;
      }

      if (handled) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [chooseSimulationBranch, simulation, simulationBranchIndex, simulationIndex, simulationOpen]);

  // Автопроигрывание журнала: один шаг раз в 900 мс, скорость — множитель.
  // На шаге таймера ждём его длительность, но не дольше 3 с: час ожидания
  // в симуляции не должен останавливать просмотр.
  useEffect(() => {
    if (!simulationPlaying || !simulation || simulation.steps.length === 0) {
      return;
    }
    if (simulationIndex >= simulation.steps.length - 1) {
      setSimulationPlaying(false);
      return;
    }
    const waitMs = Math.min(simulation.steps[simulationIndex]?.wait_ms ?? 0, 3000);
    const timer = window.setTimeout(
      () => setSimulationIndex((current) => Math.min(current + 1, simulation.steps.length - 1)),
      Math.max(900, waitMs) / simulationSpeed,
    );
    return () => window.clearTimeout(timer);
  }, [simulationPlaying, simulation, simulationIndex, simulationSpeed]);

  // Тепловая карта: бейдж с числом прохождений поверх узла, цвет — по нагрузке.
  useEffect(() => {
    const modeler = modelerRef.current;
    if (!modeler || !ready) {
      return;
    }
    const overlays = modeler.get<OverlaysLike>('overlays');
    if (simulationOpen && simulation && simulationHeatmap) {
      const counts = Object.entries(simulation.counts);
      const busiest = Math.max(1, ...counts.map(([, count]) => count));
      for (const [nodeId, count] of counts) {
        const level = count / busiest >= 0.66 ? 3 : count / busiest >= 0.33 ? 2 : 1;
        overlays.add(nodeId, 'sim-heat', {
          position: { top: -10, right: -10 },
          html: t('<span class="sim-heat sim-heat--{0}" title="Прохождений: {1}">{2}</span>', {
            0: level,
            1: count,
            2: count,
          }),
        });
      }
    }
    return () => {
      overlays.remove({ type: 'sim-heat' });
    };
  }, [simulationOpen, simulation, simulationHeatmap, ready]);

  // Координаты элементов и ломаные потоков — для оверлея токена. Точки сразу
  // в пикселях относительно холста: viewBox переводится матрицей вьюпорта,
  // поэтому токен не отстаёт после зума, панорамы, перетаскивания и этапов.
  const simulationPoints = useMemo(() => {
    const nodes: Record<string, TokenPoint> = {};
    const flows: Record<string, TokenPoint[]> = {};
    const modeler = modelerRef.current;
    const canvasEl = canvasRef.current;
    if (!modeler || !ready || !simulation || !canvasEl) {
      return { nodes, flows };
    }
    const viewport = canvasEl.querySelector<SVGGElement>('.viewport');
    const matrix = viewport?.getScreenCTM();
    if (!viewport || !matrix) {
      return { nodes, flows };
    }
    const origin = canvasEl.getBoundingClientRect();
    const toCanvas = (x: number, y: number): TokenPoint => {
      const point = new DOMPoint(x, y).matrixTransform(matrix);
      return { x: point.x - origin.left, y: point.y - origin.top };
    };
    const registry = modeler.get<ElementRegistryLike>('elementRegistry');
    const elements = registry.getAll();
    // Свёрнутый этап или пул прячет фигуру: токену там не место.
    const hidden = hiddenStageElementIds(stages, elements);
    for (const element of elements) {
      const gfx = registry.getGraphics(element);
      if (hidden.has(element.id)) {
        continue;
      }
      if (gfx && (gfx as unknown as HTMLElement).style.display === 'none') {
        continue;
      }
      const waypoints = Array.isArray(element.waypoints) ? element.waypoints : null;
      if (waypoints) {
        const points = waypoints
          .map((point) => point as { x?: number; y?: number })
          .filter(
            (point): point is { x: number; y: number } =>
              typeof point.x === 'number' && typeof point.y === 'number',
          );
        if (points.length > 1) {
          flows[element.id] = points.map((point) => toCanvas(point.x, point.y));
        }
        continue;
      }
      const center = centerOf(element);
      if (center) {
        nodes[element.id] = toCanvas(center.x, center.y);
      }
    }
    return { nodes, flows };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- геометрия снимается с DOM, эти три — ключи пересчёта
  }, [simulation, ready, viewbox, revision, stages]);

  // Подсветка: пройденный путь — visited, текущий шаг — active.
  useEffect(() => {
    const modeler = modelerRef.current;
    if (!modeler || !ready) {
      return;
    }
    const canvas = modeler.get<CanvasLike>('canvas');
    const registry = modeler.get<ElementRegistryLike>('elementRegistry');
    const marked: DiagramElement[] = [];
    const markedFlows: DiagramElement[] = [];
    if (simulationOpen && simulation) {
      simulation.steps.slice(0, simulationIndex + 1).forEach((step, index) => {
        const element = registry.get(step.node_id);
        if (element) {
          canvas.addMarker?.(
            element,
            index === simulationIndex ? 'bpmn-sim-active' : 'bpmn-sim-visited',
          );
          marked.push(element);
        }
        // Управляющий поток, по которому токен пришёл на этот шаг: делаем
        // его заметнее, чтобы путь читался не только по узлам.
        if (step.flow_id) {
          const flow = registry.get(step.flow_id);
          if (flow) {
            canvas.addMarker?.(
              flow,
              index === simulationIndex ? 'bpmn-sim-flow-active' : 'bpmn-sim-flow',
            );
            markedFlows.push(flow);
          }
        }
      });
    }
    return () => {
      for (const element of marked) {
        canvas.removeMarker?.(element, 'bpmn-sim-active');
        canvas.removeMarker?.(element, 'bpmn-sim-visited');
      }
      for (const flow of markedFlows) {
        canvas.removeMarker?.(flow, 'bpmn-sim-flow');
        canvas.removeMarker?.(flow, 'bpmn-sim-flow-active');
      }
    };
  }, [simulationOpen, simulation, simulationIndex, ready]);

  const updateStages = (next: DiagramStage[]) => {
    setStages(next);
    writeDiagramSettings({ stages: next });
  };

  const toggleStage = (stage: DiagramStage) => {
    updateStages(
      stages.map((item) => (item.id === stage.id ? { ...item, collapsed: !item.collapsed } : item)),
    );
  };

  const renameStage = (stage: DiagramStage, name: string) => {
    updateStages(stages.map((item) => (item.id === stage.id ? { ...item, name } : item)));
  };

  // Удаление этапа — это только разметка: фигуры остаются на месте.
  // Документация этапа теряется, поэтому спрашиваем подтверждение.
  const deleteStage = (stage: DiagramStage) => {
    const name = stage.name || t('Без названия');
    if (!window.confirm(t('Удалить «{0}»?', { 0: name }))) {
      return;
    }
    updateStages(removeStage(stages, stage.id));
  };

  // Новый этап добавляется справа: пул расширяется на ширину этапа, поэтому
  // уже нарисованные элементы и предыдущие фазы остаются на месте.
  const addStageToPool = (poolId: string) => {
    const pool = stagePools.find((item) => item.id === poolId);
    if (!pool) {
      return;
    }
    const next = createStage(stages, pool);
    const modeler = modelerRef.current;
    const element = modeler?.get<ElementRegistryLike>('elementRegistry').get(pool.id);
    if (modeler && element && element.type === 'bpmn:Participant') {
      const modeling = modeler.get<ModelingLike>('modeling');
      const targetWidth = Math.max(pool.width, next.x + STAGE_DEFAULT_WIDTH);
      const delta = targetWidth - pool.width;
      if (delta > 0) {
        modeling.resizeShape(element, {
          x: pool.x,
          y: pool.y,
          width: targetWidth,
          height: pool.height,
        });
        for (const lane of element.children ?? []) {
          if (lane.type !== 'bpmn:Lane') {
            continue;
          }
          modeling.resizeShape(lane, {
            x: lane.x ?? pool.x,
            y: lane.y ?? pool.y,
            width: (lane.width ?? pool.width) + delta,
            height: lane.height ?? pool.height,
          });
        }
      }
    }
    updateStages([...stages, next]);
  };

  const togglePoolStages = (poolId: string, enabled: boolean) => {
    const current = stageForPool(stages, poolId);
    if (!enabled) {
      updateStages(stages.filter((stage) => stage.poolId !== poolId));
      return;
    }
    if (current.length > 0) {
      return;
    }
    const pool = stagePools.find((item) => item.id === poolId);
    if (pool) {
      updateStages([...stages, createStage(stages, pool)]);
    }
  };

  const clearStagePreview = (drag: StageDragState) => {
    for (const item of drag.previewElements) {
      if (item.transform === null) {
        item.gfx.removeAttribute('transform');
      } else {
        item.gfx.setAttribute('transform', item.transform);
      }
    }
    for (const item of drag.poolRects) {
      item.rect.setAttribute('width', String(item.width));
    }
  };

  // На время перетаскивания фигуры и рамка пула двигаются только визуально:
  // в стек команд и в XML всё попадает одним действием при отпускании.
  const beginStageDrag = (stage: DiagramStage): StageDragState | null => {
    const modeler = modelerRef.current;
    const pool = stagePools.find((item) => item.id === stage.poolId);
    if (!modeler || !pool) {
      return null;
    }
    const registry = modeler.get<ElementRegistryLike>('elementRegistry');
    const samePool = stageForPool(stages, pool.id);
    const index = samePool.findIndex((item) => item.id === stage.id);
    if (index === -1) {
      return null;
    }
    const all = registry.getAll();
    const laterBounds = samePool.slice(index + 1).flatMap((item) => {
      const bounds = stageBounds(item, stagePools, stages);
      return bounds ? [bounds] : [];
    });
    const isStageShape = (element: DiagramElement) =>
      element.type !== 'label' &&
      element.type !== 'bpmn:Participant' &&
      element.type !== 'bpmn:Lane' &&
      typeof element.x === 'number' &&
      typeof element.y === 'number' &&
      typeof element.width === 'number' &&
      typeof element.height === 'number' &&
      !element.source &&
      !element.target;
    const movingElements = all.filter((element) => {
      if (!isStageShape(element)) {
        return false;
      }
      const centerX = element.x! + element.width! / 2;
      const centerY = element.y! + element.height! / 2;
      return laterBounds.some(
        (bounds) =>
          centerX >= bounds.x &&
          centerX < bounds.x + bounds.width &&
          centerY >= bounds.y &&
          centerY < bounds.y + bounds.height,
      );
    });
    const movedIds = new Set(movingElements.map((element) => element.id));
    const preview = all.filter(
      (element) =>
        movedIds.has(element.id) ||
        (element.labelTarget ? movedIds.has(element.labelTarget.id) : false) ||
        (element.source && element.target
          ? movedIds.has(element.source.id) && movedIds.has(element.target.id)
          : false),
    );
    const previewElements = preview.flatMap((element) => {
      const gfx = registry.getGraphics(element);
      return gfx ? [{ gfx, transform: gfx.getAttribute('transform') }] : [];
    });
    const poolElement = registry.get(pool.id);
    const poolElements = [
      poolElement,
      ...(poolElement?.children ?? []).filter((element) => element.type === 'bpmn:Lane'),
    ].filter((element): element is DiagramElement => Boolean(element));
    const poolRects = poolElements.flatMap((element) => {
      const gfx = registry.getGraphics(element);
      const rect = gfx?.querySelector('rect');
      const width = rect ? Number(rect.getAttribute('width')) : Number.NaN;
      return rect && Number.isFinite(width) ? [{ rect, width }] : [];
    });
    const bounds = stageBounds(stage, stagePools, stages);
    const contentRight = stageContentRight(stage, all, stagePools, stages);
    const contentWidth = contentRight && bounds ? contentRight - bounds.x + 16 : 0;
    const minWidth = Math.max(STAGE_MIN_WIDTH, contentWidth);
    return {
      stageId: stage.id,
      pool,
      minWidth,
      movingElements,
      previewElements,
      poolRects,
      preview: resizeStageBoundary(stages, pool, stage.id, 0, minWidth),
    };
  };

  const previewStageResize = (stage: DiagramStage, rawDelta: number): number => {
    let drag = stageDragRef.current;
    if (!drag || drag.stageId !== stage.id) {
      drag = beginStageDrag(stage);
      if (!drag) {
        return 0;
      }
      stageDragRef.current = drag;
    }
    const result = resizeStageBoundary(
      stages,
      drag.pool,
      stage.id,
      Math.round(rawDelta),
      drag.minWidth,
    );
    drag.preview = result;
    // Сдвиг слагаем с атрибутом transform: diagram-js ставит им фигуру на
    // место. CSS-свойство transform перекрыло бы атрибут, и фигура уехала бы
    // в левый верхний угол холста.
    for (const item of drag.previewElements) {
      item.gfx.setAttribute(
        'transform',
        `${item.transform ? `${item.transform} ` : ''}translate(${result.delta},0)`,
      );
    }
    for (const item of drag.poolRects) {
      item.rect.setAttribute('width', String(item.width + result.delta));
    }
    return result.delta;
  };

  const commitStageResize = (stage: DiagramStage) => {
    const drag = stageDragRef.current;
    if (!drag || drag.stageId !== stage.id) {
      return;
    }
    stageDragRef.current = null;
    clearStagePreview(drag);
    const result = drag.preview;
    if (!result.delta) {
      return;
    }
    const modeler = modelerRef.current;
    if (!modeler) {
      return;
    }
    const modeling = modeler.get<ModelingLike>('modeling');
    if (drag.movingElements.length > 0) {
      modeling.moveElements(drag.movingElements, { x: result.delta, y: 0 });
    }
    const element = modeler.get<ElementRegistryLike>('elementRegistry').get(drag.pool.id);
    if (element && element.type === 'bpmn:Participant') {
      modeling.resizeShape(element, {
        x: drag.pool.x,
        y: drag.pool.y,
        width: result.poolWidth,
        height: drag.pool.height,
      });
      for (const lane of element.children ?? []) {
        if (lane.type !== 'bpmn:Lane') {
          continue;
        }
        modeling.resizeShape(lane, {
          x: lane.x ?? drag.pool.x,
          y: lane.y ?? drag.pool.y,
          width: (lane.width ?? drag.pool.width) + result.delta,
          height: lane.height ?? drag.pool.height,
        });
      }
    }
    updateStages(result.stages);
  };

  const cancelStageResize = () => {
    const drag = stageDragRef.current;
    if (!drag) {
      return;
    }
    stageDragRef.current = null;
    clearStagePreview(drag);
  };

  // Комментарии живут в БД отдельно от XML (1.3.8): загрузка/мутации идут
  // через API, а не через стек команд — обсуждение не отменяется Ctrl+Z.
  const commentSignal = useCallback(() => {
    const controller = new AbortController();
    window.setTimeout(() => controller.abort(), 15_000);
    return controller.signal;
  }, []);

  // Для маркеров нужны все открытые ветки, а не только выбранная или
  // отфильтрованная страница.
  const loadMarkerComments = useCallback(async () => {
    try {
      const all: DiagramComment[] = [];
      let offset = 0;
      let total = 0;
      do {
        const page = await fetchComments(
          diagramId,
          { status: 'open', limit: 200, offset },
          commentSignal(),
        );
        all.push(...page.items);
        total = page.total;
        offset += page.items.length;
        if (page.items.length === 0) {
          break;
        }
      } while (all.length < total);
      setMarkerComments(all);
    } catch {
      setCommentsError(t('не удалось загрузить комментарии'));
    }
  }, [commentSignal, diagramId]);

  const loadThread = useCallback(
    async (offset = 0, append = false) => {
      const element = selectedRef.current;
      if (!element) {
        setComments([]);
        setCommentsTotal(0);
        return;
      }
      try {
        const page = await fetchComments(
          diagramId,
          {
            elementId: element.id,
            status: commentsStatus,
            authorId: commentsOnlyMine ? currentUserId : null,
            limit: 20,
            offset,
          },
          commentSignal(),
        );
        setComments((current) => (append ? [...current, ...page.items] : page.items));
        setCommentsTotal(page.total);
        setCommentsError(null);
      } catch {
        setCommentsError(t('не удалось загрузить комментарии'));
      }
    },
    [commentSignal, commentsOnlyMine, commentsStatus, currentUserId, diagramId],
  );

  useEffect(() => {
    void loadMarkerComments();
  }, [loadMarkerComments]);

  useEffect(() => {
    const elementId = selected?.id ?? null;
    if (!elementId) {
      setComments([]);
      setCommentsTotal(0);
      setThreadSubscribed(null);
      return;
    }
    setComments([]);
    setCommentsTotal(0);
    void loadThread(0, false);
    let active = true;
    fetchCommentSubscription(diagramId, elementId, commentSignal())
      .then((result) => {
        if (active) {
          setThreadSubscribed(result.subscribed);
        }
      })
      .catch(() => {
        if (active) {
          setThreadSubscribed(null);
        }
      });
    return () => {
      active = false;
    };
  }, [commentSignal, diagramId, loadThread, selected?.id]);

  useEffect(
    () => () => {
      saveAbortRef.current?.abort();
    },
    [],
  );

  const addComment = async (body: string) => {
    const element = selectedRef.current;
    if (!element) {
      return;
    }
    setCommentsBusy(true);
    try {
      await createComment(diagramId, element.id, body, commentSignal());
      setCommentsError(null);
      await Promise.all([loadThread(0, false), loadMarkerComments()]);
    } catch {
      setCommentsError(t('комментарий не отправился'));
    } finally {
      setCommentsBusy(false);
    }
  };

  const toggleCommentResolved = async (comment: DiagramComment) => {
    setCommentsBusy(true);
    try {
      await updateComment(
        diagramId,
        comment.id,
        {
          resolved: !comment.resolved_at,
        },
        commentSignal(),
      );
      setCommentsError(null);
      await Promise.all([loadThread(0, false), loadMarkerComments()]);
    } catch {
      setCommentsError(t('не удалось изменить комментарий'));
    } finally {
      setCommentsBusy(false);
    }
  };

  const removeComment = async (comment: DiagramComment) => {
    setCommentsBusy(true);
    try {
      await deleteComment(diagramId, comment.id, commentSignal());
      setCommentsError(null);
      await Promise.all([loadThread(0, false), loadMarkerComments()]);
    } catch {
      setCommentsError(t('не удалось удалить комментарий'));
    } finally {
      setCommentsBusy(false);
    }
  };

  const loadMoreComments = async () => {
    setCommentsLoadingMore(true);
    try {
      await loadThread(comments.length, true);
    } finally {
      setCommentsLoadingMore(false);
    }
  };

  const toggleCommentSubscription = async () => {
    const element = selectedRef.current;
    if (!element || commentSubscription === null) {
      return;
    }
    setCommentsBusy(true);
    try {
      const result = await setCommentSubscription(diagramId, element.id, !commentSubscription);
      setThreadSubscribed(result.subscribed);
      setCommentsError(null);
    } catch {
      setCommentsError(t('не удалось изменить подписку на ветку'));
    } finally {
      setCommentsBusy(false);
    }
  };

  // 4.7: вместо опроса раз в 30 секунд сервер присылает событие после
  // создания, правки или удаления комментария. Данные всё равно берём через
  // обычный API: он проверяет права и отдаёт актуальную страницу.
  const liveRefreshTimerRef = useRef<number | null>(null);
  const refreshCommentsLive = useCallback(() => {
    if (liveRefreshTimerRef.current !== null) {
      window.clearTimeout(liveRefreshTimerRef.current);
    }
    liveRefreshTimerRef.current = window.setTimeout(() => {
      liveRefreshTimerRef.current = null;
      void loadMarkerComments();
      if (commentsOpen) {
        void loadThread(0, false);
      }
    }, 120);
  }, [commentsOpen, loadMarkerComments, loadThread]);
  useDiagramLive(diagramId, refreshCommentsLive, ready);

  useEffect(
    () => () => {
      if (liveRefreshTimerRef.current !== null) {
        window.clearTimeout(liveRefreshTimerRef.current);
      }
    },
    [],
  );

  // Мышь на пустом холсте: ЛКМ — рамка выделения, средняя кнопка — панорама.
  // В режиме «панорама» ЛКМ остаётся за bpmn-js (MoveCanvas).
  useEffect(() => {
    const host = hostRef.current;
    const modeler = modelerRef.current;
    if (!ready || !host || !modeler) {
      return;
    }
    let drag: { startX: number; startY: number; add: boolean; moved: boolean } | null = null;
    const lastPointer = { current: null as { x: number; y: number } | null };
    const eventBus = modeler.get<EventBusLike>('eventBus');
    const onClick = (event: EditorEvent & { stopPropagation?: () => void }) => {
      if (!suppressSelectionClickRef.current) {
        return undefined;
      }
      suppressSelectionClickRef.current = false;
      event.stopPropagation?.();
      return false;
    };
    eventBus.on('element.click', 1500, onClick as (event: EditorEvent) => void);
    const onMove = (event: MouseEvent) => {
      if (!drag) {
        return;
      }
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (!drag.moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) {
        return;
      }
      drag.moved = true;
      setMarquee({
        left: Math.min(drag.startX, event.clientX),
        top: Math.min(drag.startY, event.clientY),
        width: Math.abs(dx),
        height: Math.abs(dy),
      });
    };
    const cleanup = () => {
      document.removeEventListener('mousemove', trackPointer, true);
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('mouseup', onUp, true);
      document.removeEventListener('mousemove', onLaneMove, true);
      document.removeEventListener('mouseup', onLaneUp, true);
      host.classList.remove('canvas__host--lane-drag');
      laneDrag = null;
      drag = null;
      setLaneDropPreview(null);
      setMarquee(null);
    };
    const onUp = () => {
      const current = drag;
      if (!current) {
        return;
      }
      const selection = modeler.get<SelectionLike>('selection');
      const registry = modeler.get<ElementRegistryLike>('elementRegistry');
      const canvas = modeler.get<CanvasLike>('canvas');
      if (!current.moved) {
        cleanup();
        if (!current.add) {
          selection.select([]);
        }
        return;
      }
      const rect = host.getBoundingClientRect();
      const viewbox = canvas.viewbox();
      const toCanvas = (clientX: number, clientY: number) => ({
        x: viewbox.x + (clientX - rect.left) / viewbox.scale,
        y: viewbox.y + (clientY - rect.top) / viewbox.scale,
      });
      const start = toCanvas(current.startX, current.startY);
      const last = lastPointer.current ?? { x: current.startX, y: current.startY };
      const end = toCanvas(last.x, last.y);
      const box = { x1: start.x, y1: start.y, x2: end.x, y2: end.y };
      const root = canvas.getRootElement();
      const enclosed = registry.filter(
        (element) =>
          element !== root &&
          element.type !== 'label' &&
          typeof element.x === 'number' &&
          typeof element.y === 'number' &&
          typeof element.width === 'number' &&
          typeof element.height === 'number' &&
          element.x >= Math.min(box.x1, box.x2) &&
          element.y >= Math.min(box.y1, box.y2) &&
          element.x + element.width <= Math.max(box.x1, box.x2) &&
          element.y + element.height <= Math.max(box.y1, box.y2),
      );
      const next = current.add ? [...selection.get(), ...enclosed] : enclosed;
      const unique = [...new Map(next.map((element) => [element.id, element])).values()];
      // Клик после протяжки не должен сбрасывать только что сделанное выделение.
      // Флаг снимается либо этим кликом (element.click), либо следующим
      // mousedown — без таймера, поэтому гонки с событием click нет.
      suppressSelectionClickRef.current = true;
      cleanup();
      selection.select(unique);
    };
    const trackPointer = (event: MouseEvent) => {
      lastPointer.current = { x: event.clientX, y: event.clientY };
    };
    // Дорожка: протяжка меняет её местами с соседней, а не начинает рамку.
    let laneDrag: {
      element: DiagramElement;
      startX: number;
      startY: number;
      lanes: LaneGeometry[];
    } | null = null;
    const onLaneMove = (event: MouseEvent) => {
      const current = laneDrag;
      if (!current) {
        return;
      }
      const dx = event.clientX - current.startX;
      const dy = event.clientY - current.startY;
      if (Math.abs(dx) < 4 && Math.abs(dy) < 4) {
        setLaneDropPreview(null);
        return;
      }
      host.classList.add('canvas__host--lane-drag');
      const scale = modeler.get<CanvasLike>('canvas').viewbox().scale || 1;
      const horizontal = isHorizontalLane(current.element);
      const along = horizontal ? dy / scale : dx / scale;
      const size = (horizontal ? current.element.height : current.element.width) ?? 0;
      const threshold = Math.max(24, size / 2);
      let preview: LaneDropPreview | null = null;
      if (Math.abs(along) >= threshold) {
        const plan = planLaneMove(current.lanes, current.element.id, along > 0 ? 1 : -1);
        const moved = plan?.updates.find((update) => update.id === current.element.id);
        const target = plan?.updates.find((update) => update.id !== current.element.id);
        if (moved) {
          preview = {
            laneId: current.element.id,
            targetId: target?.id ?? null,
            ...moved.bounds,
          };
        }
      }
      setLaneDropPreview((previous) =>
        sameLaneDropPreview(previous, preview) ? previous : preview,
      );
    };
    const onLaneUp = (event: MouseEvent) => {
      const current = laneDrag;
      laneDrag = null;
      host.classList.remove('canvas__host--lane-drag');
      document.removeEventListener('mousemove', onLaneMove, true);
      document.removeEventListener('mouseup', onLaneUp, true);
      setLaneDropPreview(null);
      if (!current) {
        return;
      }
      const scale = modeler.get<CanvasLike>('canvas').viewbox().scale || 1;
      const horizontal = isHorizontalLane(current.element);
      const along = horizontal
        ? (event.clientY - current.startY) / scale
        : (event.clientX - current.startX) / scale;
      const size = (horizontal ? current.element.height : current.element.width) ?? 0;
      if (Math.abs(along) < Math.max(24, size / 2)) {
        return;
      }
      suppressSelectionClickRef.current = true;
      modeler.get<CommandStackLike>('commandStack').execute('lane.reorder', {
        shape: current.element,
        step: along > 0 ? 1 : -1,
      });
    };
    const onDown = (event: MouseEvent) => {
      if (event.button !== 0 || mouseModeRef.current !== 'select') {
        return;
      }
      // Новое нажатие — новый жест: недоставленный клик прошлой рамки больше не актуален.
      suppressSelectionClickRef.current = false;
      const target = event.target;
      if (!(target instanceof Element)) {
        return;
      }
      // Панели bpmn-js (context pad, палитра, popup) лежат внутри контейнера,
      // но не являются пустым холстом: иначе рамка съедает их клики.
      // contenteditable обязателен: без него mousedown внутри прямого
      // редактирования отменяет нативное выделение слова двойным щелчком.
      if (
        target.closest(
          'button, a, input, select, textarea, [contenteditable="true"], .djs-direct-editing-parent, [role="button"], .djs-context-pad, .djs-popup, .djs-palette, .djs-overlay, .djs-minimap, .layer-resizers, .djs-resizer, .djs-bendpoint, .djs-segment-dragger, .lane-resize-band',
        )
      ) {
        return;
      }
      const rootElement = modeler.get<CanvasLike>('canvas').getRootElement();
      const elementHost = target.closest('[data-element-id]');
      const elementId = elementHost?.getAttribute('data-element-id');
      const element = elementId
        ? modeler.get<ElementRegistryLike>('elementRegistry').get(elementId)
        : undefined;
      // Дорожка: перенос начинается только у её края или на подписи. В
      // остальной части дорожка ведёт себя как полотно — там начинается
      // рамка выделения (1.10.1: раньше протяжка внутри дорожки тянула её).
      const isLaneLabel = element?.type === 'label' && element.labelTarget?.type === 'bpmn:Lane';
      const laneElement =
        element?.type === 'bpmn:Lane' ? element : isLaneLabel ? element.labelTarget : undefined;
      if (laneElement) {
        const viewbox = modeler.get<CanvasLike>('canvas').viewbox();
        const hostRect = host.getBoundingClientRect();
        const scale = viewbox.scale || 1;
        const point = {
          x: viewbox.x + (event.clientX - hostRect.left) / scale,
          y: viewbox.y + (event.clientY - hostRect.top) / scale,
        };
        const grip =
          isLaneLabel ||
          isLaneGripPoint(
            {
              x: laneElement.x ?? 0,
              y: laneElement.y ?? 0,
              width: laneElement.width ?? 0,
              height: laneElement.height ?? 0,
            },
            isHorizontalLane(laneElement),
            point,
          );
        if (grip) {
          const registry = modeler.get<ElementRegistryLike>('elementRegistry');
          const rootId = modeler.get<CanvasLike>('canvas').getRootElement()?.id;
          const lanes = registry
            .getAll()
            .filter(
              (item) =>
                item.type === 'bpmn:Lane' &&
                belongsToRoot(item, rootId) &&
                typeof item.x === 'number' &&
                typeof item.y === 'number' &&
                typeof item.width === 'number' &&
                typeof item.height === 'number',
            )
            .map((item) =>
              laneGeometry({
                id: item.id,
                x: item.x!,
                y: item.y!,
                width: item.width!,
                height: item.height!,
                di: item.di,
              }),
            );
          laneDrag = {
            element: laneElement,
            startX: event.clientX,
            startY: event.clientY,
            lanes,
          };
          modeler.get<SelectionLike>('selection').select([laneElement]);
          // bpmn-js снимает выделение по click с уже выделенного элемента:
          // без этого флага выбор дорожки сразу пропадал.
          suppressSelectionClickRef.current = true;
          document.addEventListener('mousemove', onLaneMove, true);
          document.addEventListener('mouseup', onLaneUp, true);
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }
      // Фон пула и фон дорожки ведут себя как полотно (1.9.4): в режиме
      // выделения клик по ним начинает рамку, а не тянет пул. Шапка/подпись
      // пула остаются элементом и продолжают перетаскивать его.
      const isPoolBackground = element?.type === 'bpmn:Participant';
      const isLaneBackground = element?.type === 'bpmn:Lane';
      if (elementId && element !== rootElement && !isPoolBackground && !isLaneBackground) {
        return;
      }
      drag = {
        startX: event.clientX,
        startY: event.clientY,
        add: event.shiftKey,
        moved: false,
      };
      lastPointer.current = { x: event.clientX, y: event.clientY };
      event.preventDefault();
      event.stopPropagation();
      document.addEventListener('mousemove', trackPointer, true);
      document.addEventListener('mousemove', onMove, true);
      document.addEventListener('mouseup', onUp, true);
    };
    host.addEventListener('mousedown', onDown, true);
    return () => {
      host.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('mousemove', trackPointer, true);
      cleanup();
    };
  }, [ready]);

  useEffect(() => {
    const container = hostRef.current;
    if (!container) {
      return;
    }
    setReady(false);
    focusAppliedRef.current = null;

    const modeler = new Modeler({
      container,
      additionalModules: [
        bpmnI18nModule,
        minimapModule,
        DrilldownModule,
        lockModule,
        laneCommandsModule,
        associationRoutingModule,
        associationRoutingBehaviorModule,
        customTypesModule,
        choreographyModule,
        choreographyRestrictionsModule,
        resizeModule,
        resizeAnchorModule,
        resizableOutlineModule,
      ],
      // assignee/candidateGroups — атрибуты Camunda: без расширения bpmn-js
      // пишет их в пустом неймспейсе, и XML перестаёт проходить XSD.
      moddleExtensions: { camunda: camundaModdle, bs: bsModdle },
      // 11 px — компактнее штатных 12 px и лучше помещается в фигуры.
      textRenderer: { defaultStyle: { fontSize: 11 } },
    });
    modelerRef.current = modeler;
    let disposed = false;
    const paletteNode = container.querySelector<HTMLElement>('.djs-palette');
    if (paletteNode && paletteRailRef.current) {
      paletteRailRef.current.replaceChildren(paletteNode);
    }

    const eventBus = modeler.get<EventBusLike>('eventBus');
    // Пока инструмент создания активен, его плитка остаётся подсвеченной.
    const rail = paletteRailRef.current;
    const clearPalettePick = () => {
      rail
        ?.querySelectorAll('.entry--active')
        .forEach((node) => node.classList.remove('entry--active'));
    };
    const onPalettePick = (event: Event) => {
      const target = event.target as HTMLElement | null;
      const entry = target?.closest<HTMLElement>('.djs-palette .entry[data-action]');
      if (!rail || !entry?.dataset.action?.startsWith('create.')) {
        return;
      }
      clearPalettePick();
      entry.classList.add('entry--active');
    };
    rail?.addEventListener('pointerdown', onPalettePick);
    eventBus.on('create.end', 1500, clearPalettePick);
    eventBus.on('create.cancel', 1500, clearPalettePick);
    eventBus.on('palette.create', (event) => {
      const node = (event as EditorEvent & { container?: HTMLElement }).container;
      if (node && paletteRailRef.current) {
        paletteRailRef.current.replaceChildren(node);
      }
    });
    const commandStack = modeler.get<CommandStackLike>('commandStack');
    const elementRegistry = modeler.get<ElementRegistryLike>('elementRegistry');

    eventBus.on('selection.changed', (event) => {
      const element = event.newSelection?.[0] ?? null;
      selectedRef.current = element;
      setSelected(element);
      setRevision((value) => value + 1);
      // Ручки ресайза пересоздаются на это же событие: разворачиваем их
      // под повёрнутый фрейм уже после bpmn-js.
      syncRotatedResizers(element, modeler.get<CanvasLike>('canvas').getLayer('resizers'));
      syncLaneResizeBands(modeler, element, modeler.get<CanvasLike>('canvas').getLayer('resizers'));
    });

    eventBus.on('shape.changed', (event) => {
      syncRotatedResizers(
        event.element ?? selectedRef.current,
        modeler.get<CanvasLike>('canvas').getLayer('resizers'),
      );
      syncLaneResizeBands(
        modeler,
        selectedRef.current,
        modeler.get<CanvasLike>('canvas').getLayer('resizers'),
      );
    });

    // Контур создаётся лениво на выделении. Разворачиваем его уже после
    // bpmn-js, иначе после перезагрузки он остаётся горизонтальным.
    eventBus.on('selection.changed', 500, (event) => {
      for (const element of event.newSelection ?? []) {
        syncRotatedOutline(
          element,
          elementRegistry.getGraphics(element) as SVGGElement | undefined,
        );
      }
    });
    eventBus.on('shape.changed', 400, (event) => {
      const element = event.element;
      if (element) {
        syncRotatedOutline(
          element,
          event.gfx ?? (elementRegistry.getGraphics(element) as SVGGElement | undefined),
        );
      }
    });

    // Ресайз дорожки двигает соседние дорожки, но превью diagram-js рисует
    // только рамку. Сдвиг показываем сами. Рамку тоже ограничиваем: граница
    // остановится там, где упрётся в элемент.
    eventBus.on('resize.move', 1450, (event) => {
      const shape = event.context?.shape;
      const bounds = event.context?.newBounds;
      if (shape?.type !== 'bpmn:Lane' || !bounds) {
        return;
      }
      const shown = showLaneResizePreview(modeler, shape, {
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
      });
      if (shown && event.context) {
        event.context.newBounds = shown;
      }
    });

    eventBus.on('resize.start', 1700, () => {
      clearLaneResizePreview(modeler);
    });

    eventBus.on('resize.end', 1700, () => {
      clearLaneResizePreview(modeler);
    });

    // Снаппинг bpmn-js считает дельту в осях холста и на повёрнутой рамке
    // портит её; для таких элементов отключаем привязку на время ресайза.
    eventBus.on('resize.move', 1600, (event) => {
      if (!rotatedFrameAngle(event.context?.shape ?? selectedRef.current)) {
        return;
      }
      (event as { snapped?: { x: boolean; y: boolean } }).snapped = { x: true, y: true };
    });

    // Ручки стоят на повёрнутой рамке, поэтому движение мыши переводим
    // в оси самой рамки: иначе перетаскивание угла меняет не ту сторону.
    eventBus.on('resize.move', 1500, (event) => {
      const angle = rotatedFrameAngle(event.context?.shape ?? selectedRef.current);
      if (!angle || typeof event.dx !== 'number' || typeof event.dy !== 'number') {
        return;
      }
      const radians = (angle * Math.PI) / 180;
      const cos = Math.cos(radians);
      const sin = Math.sin(radians);
      const dx = event.dx * cos + event.dy * sin;
      const dy = -event.dx * sin + event.dy * cos;
      event.dx = dx;
      event.dy = dy;
    });

    // Повёрнутый фрейм bpmn-js крутит вокруг центра. Когда меняется одна
    // сторона, центр смещается и весь фрейм «уезжает» вбок. Сдвигаем рамку
    // так, чтобы неподвижная сторона осталась на месте в осях холста.
    eventBus.on('resize.move', 900, (event) => {
      const shape = event.context?.shape;
      const bounds = event.context?.newBounds;
      const angle = rotatedFrameAngle(shape);
      if (!angle || !bounds || !shape) {
        return;
      }
      // Запоминаем рамку до сдвига: на коммите высота аннотации уже
      // подогнана под текст, и компенсацию нужно считать заново.
      if (shape.id) {
        resizeRawBounds.set(shape.id, {
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
        });
      }
      compensateRotatedBounds(shape, bounds, angle);
    });

    // Аннотация после ресайза подгоняет высоту под текст (TextAnnotationBehavior),
    // поэтому финальную рамку выравниваем уже по итоговым размерам.
    eventBus.on('commandStack.shape.resize.preExecute', 500, (event) => {
      const shape = event.context?.shape;
      const bounds = event.context?.newBounds;
      const angle = rotatedFrameAngle(shape);
      if (!angle || !bounds || !shape) {
        return;
      }
      const raw = shape.id ? resizeRawBounds.get(shape.id) : undefined;
      if (raw) {
        // Ширину и позицию берём из последнего превью, высоту — итоговую
        // (TextAnnotationBehavior уже подогнал её под текст).
        bounds.x = raw.x;
        bounds.width = raw.width;
        resizeRawBounds.delete(shape.id!);
      }
      compensateRotatedBounds(shape, bounds, angle);
    });

    // Круги событий и ромбы шлюзов рисуются по средней величине сторон:
    // при свободном ресайзе рамка расходится с фигурой, поэтому держим
    // такие элементы квадратными.
    eventBus.on('resize.move', 750, (event) => {
      const context = event.context;
      const shape = context?.shape;
      const next = context?.newBounds;
      const direction = context?.direction;
      if (
        !context ||
        !shape ||
        !next ||
        !direction ||
        !keepsSquareFrame(shape) ||
        typeof shape.x !== 'number' ||
        typeof shape.y !== 'number' ||
        typeof shape.width !== 'number' ||
        typeof shape.height !== 'number'
      ) {
        return;
      }
      context.newBounds = squareResizeBounds(
        { x: shape.x, y: shape.y, width: shape.width, height: shape.height },
        next,
        direction,
      );
    });

    // Превью ресайза diagram-js рисует по непревращённой рамке: разворачиваем
    // его вместе с фреймом, иначе при перетаскивании кажется, что он растёт
    // в ширину, а не вдоль текста.
    eventBus.on('resize.move', 400, (event) => {
      const frame = event.context?.frame;
      const bounds = event.context?.newBounds;
      const angle = rotatedFrameAngle(event.context?.shape ?? selectedRef.current);
      if (!frame) {
        return;
      }
      if (!angle || !bounds) {
        frame.removeAttribute('transform');
        return;
      }
      const cx = bounds.x + bounds.width / 2;
      const cy = bounds.y + bounds.height / 2;
      frame.setAttribute('transform', `rotate(${angle} ${cx} ${cy})`);
    });

    // BpmnReplace копирует только цвета (fill/stroke). Остальные bs:*-стили
    // (выравнивание, вертикаль, шрифт, thickness и т.п.) переносим сами,
    // иначе смена типа события/задачи сбрасывает оформление текста.
    eventBus.on('replace.end', (event) => {
      const replaceEvent = event as unknown as {
        element?: DiagramElement;
        newElement?: DiagramElement;
      };
      const oldElement = replaceEvent.element;
      const newElement = replaceEvent.newElement;
      if (!oldElement || !newElement || !oldElement.di || !newElement.di) {
        return;
      }
      const oldDi = oldElement.di as Record<string, unknown>;
      const newDi = newElement.di as Record<string, unknown>;
      const styleKeys = [
        'fontFamily',
        'fontSize',
        'fontColor',
        'fontBold',
        'fontItalic',
        'textAlign',
        'textVerticalAlign',
        'textDirection',
        'opacity',
        'strokeWidth',
        'strokeStyle',
      ];
      for (const key of styleKeys) {
        if (oldDi[key] !== undefined) {
          newDi[key] = oldDi[key];
        }
      }
      const oldDiAttrs = oldDi.$attrs as Record<string, string> | undefined;
      const newDiAttrs = ((newDi.$attrs as Record<string, string> | undefined) ??= {});
      for (const [key, value] of Object.entries(oldDiAttrs ?? {})) {
        if (key.startsWith('bs:')) {
          newDiAttrs[key] = value;
        }
      }
      for (const [key, value] of Object.entries(oldDi)) {
        if (key.startsWith('bs:')) {
          newDiAttrs[key] = String(value);
        }
      }
      const oldBoAttrs = oldElement.businessObject?.$attrs as Record<string, string> | undefined;
      if (oldBoAttrs) {
        const newBo = newElement.businessObject as { $attrs?: Record<string, string> } | undefined;
        if (newBo) {
          const newBoAttrs = (newBo.$attrs ??= {});
          for (const [key, value] of Object.entries(oldBoAttrs)) {
            if (key.startsWith('bs:')) {
              newBoAttrs[key] = value;
            }
          }
        }
      }
      applyAllStylesRef.current(modeler);
    });

    const annotationLabelTarget = (labelElement: DiagramElement | undefined) => {
      const target = labelElement?.type === 'label' ? labelElement.labelTarget : labelElement;
      if (target?.businessObject?.$type !== 'bpmn:TextAnnotation') {
        return null;
      }
      return target;
    };

    const styleDirectEditing = (element: DiagramElement | undefined) => {
      if (!element) {
        return;
      }
      const owner = element.type === 'label' ? element.labelTarget : element;
      const content = hostRef.current?.querySelector<HTMLElement>('.djs-direct-editing-content');
      if (!owner || !content) {
        return;
      }
      const style = readExtendedStyle(owner.di);
      const zoom = modeler.get<CanvasLike>('canvas').viewbox().scale || 1;
      const fontSize = Number.parseFloat(style.fontSize);
      if (Number.isFinite(fontSize)) {
        content.style.fontSize = `${fontSize * zoom}px`;
      }
      content.style.fontFamily = style.fontFamily || '';
      content.style.fontWeight = style.isBold ? '700' : '';
      content.style.fontStyle = style.isItalic ? 'italic' : '';
      // Цвет из стиля важнее темы; без него поле наследует цвет темы, иначе
      // тёмный текст пропадал на тёмной панели редактирования.
      if (style.fontColor) {
        content.style.setProperty('color', style.fontColor, 'important');
      } else {
        content.style.removeProperty('color');
      }
      if (owner.businessObject?.$type === 'bpmn:TextAnnotation') {
        // Текст заметки на холсте рисуется 11 px; поле правки подгоняем под
        // тот же размер с учётом масштаба, чтобы шрифт не «прыгал» при вводе.
        content.style.fontSize = `${(Number.isFinite(fontSize) ? fontSize : 11) * zoom}px`;
        content.style.lineHeight = '1.35';
      }
    };
    eventBus.on('directEditing.activate', (event) => {
      styleDirectEditing(event.active?.element);
    });
    eventBus.on('directEditing.complete', () => {
      window.setTimeout(() => {
        if (!disposed) {
          applyAllStylesRef.current(modeler);
        }
      }, 0);
    });

    // Прямое редактирование на холсте меняет только plain-text `text`.
    // Синхронизируем `bs:markdown`, иначе заметка останется с прежним
    // Markdown или опустеет; на undo возвращаем прежний Markdown.
    eventBus.on('commandStack.element.updateLabel.preExecute', 1000, (event) => {
      const context = event.context;
      const target = annotationLabelTarget(context?.element);
      const attrs = target?.businessObject.$attrs;
      if (!context || !target || !attrs) {
        return;
      }
      if (Object.prototype.hasOwnProperty.call(attrs, 'bs:markdown')) {
        context.__bsOldMarkdown = attrs['bs:markdown'];
      }
    });
    eventBus.on('commandStack.element.updateLabel.executed', 1000, (event) => {
      const context = event.context;
      const target = annotationLabelTarget(context?.element);
      if (!context || !target || annotationMarkdownSyncRef.current === target.id) {
        return;
      }
      const attrs = (target.businessObject.$attrs ??= {});
      if (!Object.prototype.hasOwnProperty.call(attrs, 'bs:markdown')) {
        return;
      }
      attrs['bs:markdown'] = target.businessObject.text ?? '';
    });
    eventBus.on('commandStack.element.updateLabel.reverted', 1000, (event) => {
      const context = event.context;
      const target = annotationLabelTarget(context?.element);
      const attrs = target?.businessObject.$attrs;
      if (!context || !target || !attrs) {
        return;
      }
      if (Object.prototype.hasOwnProperty.call(attrs, 'bs:markdown')) {
        attrs['bs:markdown'] = String(context.__bsOldMarkdown ?? '');
      }
    });

    eventBus.on('commandStack.shape.create.postExecuted', (event) => {
      applyDefaultStyle(event.context?.shape, modeler);
    });
    eventBus.on('commandStack.connection.create.postExecuted', (event) => {
      applyDefaultStyle(event.context?.connection, modeler);
    });

    // bpmn-js переупорядочивает группы по модели уже после commandStack.changed.
    // Возвращаем пул в начало слоя ещё раз, когда порядок окончательно собран.
    eventBus.on('elements.changed', 500, () => {
      sendPoolsBehindElements(modeler);
      scheduleFrameBackgrounds(modeler);
    });

    // При перетаскивании/изменении размера рам bpmn-js обновляет их gfx
    // каждый кадр: фоновый слой должен успевать за геометрией.
    eventBus.on('element.changed', 500, (event) => {
      if (
        event.element?.type &&
        ['bpmn:Participant', 'bpmn:Lane', 'bpmn:Group'].includes(event.element.type)
      ) {
        scheduleFrameBackgrounds(modeler);
      }
      const changed = event.element;
      if (changed) {
        const changedGfx = event.gfx ?? elementRegistry.getGraphics(changed);
        renderChoreographyShape(changedGfx, changed);
        styleChoreographyConnection(changedGfx, changed.businessObject);
      }
      if (changed?.businessObject?.$type === 'bpmn:TextAnnotation') {
        const changedGfx = event.gfx ?? elementRegistry.getGraphics(changed);
        changedGfx?.classList.toggle('bs-note', isAnnotationNote(changed.businessObject));
        const style = readExtendedStyle(changed.di);
        renderAnnotationMarkdown(
          changedGfx,
          readAnnotationMarkdown(changed.businessObject),
          changed.x === undefined ||
            changed.y === undefined ||
            changed.width === undefined ||
            changed.height === undefined
            ? undefined
            : {
                x: changed.x,
                y: changed.y,
                width: changed.width,
                height: changed.height,
              },
          {
            fontFamily: style.fontFamily || undefined,
            fontSize: Number.parseFloat(style.fontSize) || undefined,
            color: style.fontColor || undefined,
            bold: style.isBold,
            italic: style.isItalic,
          },
        );
      }
    });

    eventBus.on('commandStack.changed', () => {
      const stack = modeler.get<CommandStackLike>('commandStack');
      setCanUndo(stack.canUndo());
      setCanRedo(stack.canRedo());
      // Undo/redo может вернуть прежнюю тему или позицию легенды: состояние
      // панелей синхронизируем с документом до перерисовки стилей.
      const stored = readDiagramSettings(findDefinitions(modeler), resizeDefaultsRef.current);
      const storedTheme = stored.theme ?? defaultThemeRef.current;
      if (storedTheme !== themeRef.current) {
        themeRef.current = storedTheme;
        setThemeId(storedTheme);
      }
      setCanvasTheme(currentTheme());
      setStages(stored.stages ?? []);
      const resizeChanged =
        stored.resizeTasks !== resizePermissions.tasks ||
        stored.resizeOthers !== resizePermissions.others;
      resizePermissions.tasks = stored.resizeTasks;
      resizePermissions.others = stored.resizeOthers;
      boundaryEventSettings.compact = stored.compactBoundaryEvents;
      setResizeSettings({
        tasks: stored.resizeTasks,
        others: stored.resizeOthers,
        compactBoundaryEvents: stored.compactBoundaryEvents,
      });
      if (resizeChanged) {
        refreshResizeHandles(modeler);
      }
      applyAllStyles(modeler);
      setRevision((value) => value + 1);
      scheduleLocalDraft();
      if (collabActiveRef.current) {
        // 4.4: версию сохраняет сервер из сходящегося CRDT-документа,
        // поэтому клиентский PUT с устаревшим ETag не нужен.
        setSave((current) => (current.kind === 'saving' ? current : { kind: 'saved' }));
      } else {
        setSave((current) => (current.kind === 'saving' ? current : { kind: 'dirty' }));
        scheduleServerSave();
      }
    });

    const prepared = prepareForModeler(initialXml);
    setChoreographyDiagram(prepared.choreography);
    if (prepared.choreography) {
      setSimulationOpen(false);
    }
    modeler
      .importXML(prepared.xml)
      .then(() => {
        if (disposed) {
          return;
        }
        const finishImport = () => {
          rebuildPalette(modeler);
          modeler.get<CanvasLike>('canvas').zoom('fit-viewport');
          setMinimapOpen(modeler.get<MinimapLike>('minimap').isOpen());
          const stored = readDiagramSettings(findDefinitions(modeler), resizeDefaultsRef.current);
          const storedTheme = stored.theme ?? defaultThemeRef.current;
          themeRef.current = storedTheme;
          setThemeId(storedTheme);
          setCanvasTheme(currentTheme());
          setStages(stored.stages ?? []);
          resizePermissions.tasks = stored.resizeTasks;
          resizePermissions.others = stored.resizeOthers;
          boundaryEventSettings.compact = stored.compactBoundaryEvents;
          setResizeSettings({
            tasks: stored.resizeTasks,
            others: stored.resizeOthers,
            compactBoundaryEvents: stored.compactBoundaryEvents,
          });
          setViewbox(modeler.get<CanvasLike>('canvas').viewbox());
          const normalized = normalizeImportedLaneBounds(modeler);
          const normalizedAssociations = normalizeImportedAssociations(modeler);
          applyAllStyles(modeler);
          const unknownTypes = unknownCustomTypeIds(modeler);
          if (unknownTypes.length > 0) {
            notify(
              'info',
              t('Неизвестные свои типы: {0}. Узлы сохранены как стандартные BPMN-элементы.', {
                0: unknownTypes.join(', '),
              }),
            );
          }
          setReady(true);
          // Миграция диагональных связей — реальное изменение, его нужно сохранить.
          localNormalizedRef.current = normalized || normalizedAssociations;
          setSave({ kind: normalized || normalizedAssociations ? 'dirty' : 'saved' });
        };
        // 6.2: на больших схемах сначала отдаём браузеру первый кадр, затем
        // выполняем дорогую раскраску и нормализацию геометрии.
        const elements = modeler.get<ElementRegistryLike>('elementRegistry').getAll().length;
        if (elements > 700) {
          window.requestAnimationFrame(() => {
            if (!disposed) {
              finishImport();
            }
          });
        } else {
          finishImport();
        }
      })
      .catch((reason: unknown) => {
        if (!disposed) {
          setLoadError(
            reason instanceof Error ? reason.message : t('не удалось открыть диаграмму'),
          );
        }
      });

    const stopCulling = installViewportCulling(modeler);
    const onPointerMove = (event: PointerEvent) => {
      pointerRef.current = { x: event.clientX, y: event.clientY };
    };
    container.addEventListener('pointermove', onPointerMove);

    return () => {
      disposed = true;
      stopCulling();
      container.removeEventListener('pointermove', onPointerMove);
      rail?.removeEventListener('pointerdown', onPalettePick);
      if (serverTimerRef.current !== null) {
        window.clearTimeout(serverTimerRef.current);
        serverTimerRef.current = null;
      }
      if (localTimerRef.current !== null) {
        window.clearTimeout(localTimerRef.current);
        localTimerRef.current = null;
      }
      if (frameBackgroundsRafRef.current !== null) {
        window.cancelAnimationFrame(frameBackgroundsRafRef.current);
        frameBackgroundsRafRef.current = null;
      }
      selectedRef.current = null;
      modelerRef.current = null;
      commandStack.canUndo();
      modeler.destroy();
    };
  }, [initialXml, notify, scheduleLocalDraft, scheduleServerSave]);

  // Полосы этапов живут в координатах холста: следим за зумом/панорамой.
  useEffect(() => {
    const modeler = modelerRef.current;
    if (!ready || !modeler) {
      return;
    }
    const canvas = modeler.get<CanvasLike>('canvas');
    const eventBus = modeler.get<EventBusLike>('eventBus');
    setViewbox(canvas.viewbox());
    const onViewboxChanged = (event: EditorEvent) => {
      if (event.viewbox) {
        setViewbox(event.viewbox);
      }
    };
    eventBus.on('canvas.viewbox.changed', onViewboxChanged);
    return () => eventBus.off?.('canvas.viewbox.changed', onViewboxChanged);
  }, [ready]);

  // 4.3: свой курсор уходит не чаще 12 раз в секунду; координаты — в системе
  // диаграммы, чтобы у другого человека они не зависели от его зума и панорамы.
  const sendPresenceCursor = presence.sendCursor;
  useEffect(() => {
    const canvasEl = canvasRef.current;
    if (!ready || !canvasEl) {
      return;
    }
    let last = 0;
    const onMove = (event: PointerEvent) => {
      const now = performance.now();
      if (now - last < 80) {
        return;
      }
      last = now;
      const view = modelerRef.current?.get<CanvasLike>('canvas').viewbox();
      if (!view) {
        return;
      }
      const point = diagramPointFromClient(
        { x: event.clientX, y: event.clientY },
        canvasEl.getBoundingClientRect(),
        view,
      );
      sendPresenceCursor(point.x, point.y);
    };
    canvasEl.addEventListener('pointermove', onMove);
    return () => canvasEl.removeEventListener('pointermove', onMove);
  }, [ready, sendPresenceCursor]);

  // 4.4: общий документ. Локальные команды после паузы уходят в Yjs, чужие
  // изменения переимпортируются на холст; undo после чужой правки сбрасывается.
  const collabFragment = collab.fragment;
  const collabSynced = collab.synced;
  useEffect(() => {
    const modeler = modelerRef.current;
    if (!ready || !modeler || !collabFragment || !collabSynced) {
      return;
    }
    const fragment = collabFragment;
    const canvas = modeler.get<CanvasLike>('canvas');
    const elementRegistry = modeler.get<ElementRegistryLike>('elementRegistry');
    const selection = modeler.get<SelectionLike>('selection');
    const eventBus = modeler.get<EventBusLike>('eventBus');
    let disposed = false;
    let applying = false;
    let localTimer: number | null = null;
    let remoteTimer: number | null = null;
    let validationTimer: number | null = null;
    let lastXml: string | null = null;

    // 4.4: сервер сохраняет версию из CRDT сам, поэтому "saved" не меняется.
    // Старый отчёт всё равно устарел: сбрасываем его и в авторежиме
    // запрашиваем новый после паузы (сервер flush-ит версию через 0.8 с).
    const invalidateValidation = () => {
      setValidation(null);
      setValidationError(null);
      if (validationModeRef.current === 'manual' && !problemsOpenRef.current) {
        return;
      }
      if (validationTimer !== null) {
        window.clearTimeout(validationTimer);
      }
      validationTimer = window.setTimeout(() => {
        validationTimer = null;
        setValidationNonce((value) => value + 1);
      }, 1200);
    };

    const applyRemote = async (xml: string) => {
      if (disposed) {
        return;
      }
      const viewbox = canvas.viewbox();
      const selectedIds = selection.get().map((element) => element.id);
      applying = true;
      try {
        const prepared = prepareForModeler(xml);
        await modeler.importXML(prepared.xml);
        if (disposed) {
          return;
        }
        setChoreographyDiagram(prepared.choreography);
        rebuildPalette(modeler);
        canvas.viewbox(viewbox);
        const restored = selectedIds
          .map((id) => elementRegistry.get(id))
          .filter((element): element is DiagramElement => Boolean(element));
        if (restored.length > 0) {
          selection.select(restored);
        }
        applyAllStylesRef.current(modeler);
        setRevision((value) => value + 1);
        setSave({ kind: 'saved' });
        invalidateValidation();
      } catch {
        // Промежуточный чужой документ может быть невалиден: холст не ломаем,
        // следующая правка принесёт исправленное состояние.
      } finally {
        applying = false;
      }
    };

    const store = async () => {
      if (disposed) {
        return;
      }
      // Импорт чужого состояния короткий; Ctrl+S не должен молча потеряться.
      for (let attempt = 0; attempt < 50 && applying; attempt += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 20));
      }
      if (disposed || applying) {
        return;
      }
      const result = await saveXmlForStorage(modeler, false);
      if (!result.xml || disposed) {
        return;
      }
      applying = true;
      try {
        syncFragment(fragment, result.xml);
        lastXml = fragmentToXml(fragment);
      } finally {
        applying = false;
      }
    };

    const onLocalChange = () => {
      if (applying) {
        return;
      }
      invalidateValidation();
      if (localTimer !== null) {
        window.clearTimeout(localTimer);
      }
      localTimer = window.setTimeout(() => {
        localTimer = null;
        void store();
      }, 200);
    };

    const onRemoteChange = () => {
      if (applying) {
        return;
      }
      if (remoteTimer !== null) {
        window.clearTimeout(remoteTimer);
      }
      remoteTimer = window.setTimeout(() => {
        remoteTimer = null;
        const xml = fragmentToXml(fragment);
        if (!xml || xml === lastXml) {
          return;
        }
        lastXml = xml;
        void applyRemote(xml);
      }, 80);
    };

    eventBus.on('commandStack.changed', onLocalChange);
    fragment.observeDeep(onRemoteChange);
    collabActiveRef.current = true;
    collabStoreRef.current = store;

    void (async () => {
      const current = await saveXmlForStorage(modeler, false);
      if (disposed || !current.xml) {
        return;
      }
      const remote = fragmentToXml(fragment);
      if (localNormalizedRef.current) {
        // Локальная миграция важнее исходной серверной геометрии, но не
        // трогает чужие узлы: syncFragment меняет только расхождения.
        applying = true;
        try {
          if (remote) {
            syncFragment(fragment, current.xml);
          } else {
            seedFragment(fragment, current.xml);
          }
        } finally {
          applying = false;
        }
        lastXml = fragmentToXml(fragment);
        localNormalizedRef.current = false;
        setSave({ kind: 'saved' });
        return;
      }
      if (!remote) {
        applying = true;
        try {
          seedFragment(fragment, current.xml);
        } finally {
          applying = false;
        }
        lastXml = fragmentToXml(fragment);
        setSave({ kind: 'saved' });
        return;
      }
      lastXml = remote;
      if (remote !== current.xml && !xmlEquivalent(remote, current.xml)) {
        await applyRemote(remote);
      } else {
        setSave({ kind: 'saved' });
      }
    })();

    return () => {
      disposed = true;
      collabActiveRef.current = false;
      if (collabStoreRef.current === store) {
        collabStoreRef.current = null;
      }
      if (localTimer !== null) {
        window.clearTimeout(localTimer);
      }
      if (remoteTimer !== null) {
        window.clearTimeout(remoteTimer);
      }
      if (validationTimer !== null) {
        window.clearTimeout(validationTimer);
      }
      eventBus.off?.('commandStack.changed', onLocalChange);
      fragment.unobserveDeep(onRemoteChange);
    };
  }, [ready, collabFragment, collabSynced]);

  // Этапы привязаны к пулам: пересчитываем их границы после перетаскивания,
  // изменения размера пула и добавления/удаления участников.
  // Берём только элементы текущей плоскости: внутри подпроцесса реестр
  // хранит и дорожки, и пулы родительской плоскости, а рисовать их там нельзя.
  useEffect(() => {
    const modeler = modelerRef.current;
    if (!ready || !modeler) {
      return;
    }
    const registry = modeler.get<ElementRegistryLike>('elementRegistry');
    const syncPlaneElements = () => {
      const rootId = modeler.get<CanvasLike>('canvas').getRootElement()?.id;
      const all = registry.getAll().filter((element) => belongsToRoot(element, rootId));
      setStagePools(collectStagePools(all));
      setLaneRoles(collectLaneRoles(all));
    };
    syncPlaneElements();
    const eventBus = modeler.get<EventBusLike>('eventBus');
    eventBus.on('root.set', syncPlaneElements);
    return () => eventBus.off?.('root.set', syncPlaneElements);
  }, [ready, revision]);

  // Свёрнутый этап прячет фигуры внутри своей фазы; модель и XML не меняются.
  useEffect(() => {
    const modeler = modelerRef.current;
    if (!ready || !modeler) {
      return;
    }
    const registry = modeler.get<ElementRegistryLike>('elementRegistry');
    const hidden = hiddenStageElementIds(stages, registry.getAll(), stagePools);
    // Каждый запуск заново выставляет видимость всем элементам. Очистка,
    // которая снимала display, давала вспышку фигур при любом изменении
    // revision (клик по холсту): этап «разворачивался и сразу сворачивался».
    for (const element of registry.getAll()) {
      const gfx = registry.getGraphics(element);
      if (gfx) {
        gfx.style.display = hidden.has(element.id) ? 'none' : '';
      }
    }
  }, [stages, stagePools, ready, revision]);

  // Проверка идёт по сохранённой версии: после успешного PUT отчёт обновляется.
  useEffect(() => {
    if (!ready) {
      return;
    }
    if (save.kind !== 'saved') {
      // Пока есть несохранённые правки, старые значки и находки могут врать.
      setValidation(null);
      setValidationBusy(false);
      setValidationError(null);
      return;
    }
    if (
      validationMode === 'manual' &&
      !problemsOpen &&
      validationNonce === lastValidationNonceRef.current
    ) {
      // В ручном режиме сохранение не запускает проверку, пока панель закрыта.
      // Открытая панель обновляется после сохранения сама: правка элемента
      // не должна требовать закрыть и снова открыть «Проблемы».
      setValidationBusy(false);
      return;
    }
    lastValidationNonceRef.current = validationNonce;
    const controller = new AbortController();
    setValidationBusy(true);
    setValidationError(null);
    // Небольшой дебаунс гасит лишние запросы, если сохранение и открытие
    // панели происходят почти одновременно.
    const timer = window.setTimeout(() => {
      const styleOverride = loadValidationStyleOverride();
      fetchValidation(diagramId, controller.signal, {
        // Не отправляем значение по умолчанию: без явной настройки действует
        // конфиг сервера, а не localStorage.
        style: styleOverride === undefined ? undefined : styleOverride ? 'on' : 'off',
        strict: loadValidationStrictOverride(),
        styleDisabled: loadDisabledStyleRules(),
        branchCondition: loadGatewayBranchConditionOverride(),
      })
        .then((report) => setValidation(report))
        .catch(() => {
          // Значки не должны мешать редактированию, если проверка недоступна.
          if (!controller.signal.aborted) {
            setValidationError(t('Не удалось получить результаты проверки.'));
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setValidationBusy(false);
          }
        });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [diagramId, problemsOpen, ready, save.kind, validationNonce, validationMode]);

  const downloadReport = async () => {
    if (reportDownloading) {
      return;
    }
    setReportDownloading(true);
    try {
      const blob = await downloadValidationReport(diagramId);
      downloadBlob(blob, `bpmn-${diagramId.slice(0, 8)}-validation.docx`);
      notify('success', t('Отчёт проверки готов'));
    } catch {
      setValidationError(t('Не удалось скачать отчёт проверки.'));
    } finally {
      setReportDownloading(false);
    }
  };

  // Находка может относиться ко всей схеме (корень, процесс, collaboration):
  // у такого элемента нет своей геометрии, а его выбор показывает context pad
  // с «удалить», стирающим схему целиком. Такие находки только подсвечиваем.
  const isDiagramWideFinding = (element: DiagramElement) => {
    if (!element.parent) {
      return true;
    }
    return (
      element.type === 'bpmn:Process' ||
      element.type === 'bpmn:Collaboration' ||
      element.type === 'bpmn:Definitions'
    );
  };

  // Переход к находке не должен показывать context pad: у пула или дорожки
  // «удалить» тоже убирает слишком много, а пользователь пришёл посмотреть
  // находку, а не редактировать элемент.
  const focusFindingElement = (element: DiagramElement) => {
    const modeler = modelerRef.current;
    if (!modeler) {
      return;
    }
    modeler.get<SelectionLike>('selection').select([element]);
    modeler.get<ContextPadLike>('contextPad', false)?.close();
    modeler.get<CanvasLike>('canvas').scrollToElement(element, 80);
    setInspectorOpen(true);
  };

  // Контракт ссылки `/d/{id}?element={elementId}`: после загрузки схемы
  // выбираем элемент, прокручиваем к нему и открываем инспектор.
  useEffect(() => {
    if (!ready || !focusElementId || focusAppliedRef.current === focusElementId) {
      return;
    }
    const modeler = modelerRef.current;
    if (!modeler) {
      return;
    }
    focusAppliedRef.current = focusElementId;
    const registry = modeler.get<ElementRegistryLike>('elementRegistry');
    let element = registry.get(focusElementId);
    if (element?.type === 'label' && element.labelTarget) {
      element = element.labelTarget;
    }
    if (!element) {
      notify('info', t('Элемент {0} не найден на схеме', { 0: focusElementId }));
      return;
    }
    focusFindingElement(element);
  }, [ready, focusElementId, notify]);

  // Маркеры предупреждений/ошибок: цвет значка — худшая severity элемента.
  useEffect(() => {
    const modeler = modelerRef.current;
    if (!ready || !warningsOpen || !modeler || !validation) {
      return;
    }
    const overlays = modeler.get<OverlaysLike>('overlays');
    const registry = modeler.get<ElementRegistryLike>('elementRegistry');
    overlays.remove({ type: VALIDATION_OVERLAY_TYPE });
    for (const [elementId, summary] of summarizeFindingsByElement(validation.findings)) {
      const element = registry.get(elementId);
      if (!element) {
        continue;
      }
      const badge = document.createElement('button');
      badge.type = 'button';
      badge.className = `validation-pin validation-pin--${summary.severity}`;
      badge.textContent = validationBadgeText(summary.severity);
      badge.title = validationBadgeTitle(summary);
      badge.setAttribute('aria-label', badge.title);
      badge.dataset['validationElement'] = elementId;
      const badgeFinding =
        validation.findings.find(
          (finding) => finding.element_id === elementId && finding.severity === summary.severity,
        ) ?? validation.findings.find((finding) => finding.element_id === elementId);
      badge.addEventListener('click', (event) => {
        event.stopPropagation();
        if (!isDiagramWideFinding(element)) {
          focusFindingElement(element);
        }
        setProblemsOpen(true);
        setHighlightedFinding(badgeFinding ?? null);
      });
      overlays.add(elementId, VALIDATION_OVERLAY_TYPE, {
        position: { top: -12, left: -12 },
        html: badge,
      });
    }
    return () => {
      if (modelerRef.current === modeler) {
        overlays.remove({ type: VALIDATION_OVERLAY_TYPE });
      }
    };
  }, [validation, warningsOpen, ready]);

  const openFinding = (finding: ValidationFinding) => {
    const modeler = modelerRef.current;
    if (!modeler) {
      return;
    }
    const registry = modeler.get<ElementRegistryLike>('elementRegistry');
    const messageId = elementIdFromMessage(finding.message);
    const element =
      (messageId ? registry.get(messageId) : undefined) ??
      (finding.element_id ? registry.get(finding.element_id) : undefined);
    if (!element) {
      if (messageId) {
        notify('info', t('Элемент {0} не найден на схеме', { 0: messageId }));
      }
      return;
    }
    if (!isDiagramWideFinding(element)) {
      focusFindingElement(element);
    }
    setProblemsOpen(true);
    setHighlightedFinding(finding);
  };

  const openErrorElement = (message: string) => {
    const modeler = modelerRef.current;
    const id = elementIdFromMessage(message);
    if (!modeler || !id) {
      return;
    }
    const element = modeler.get<ElementRegistryLike>('elementRegistry').get(id);
    if (!element) {
      notify('info', t('Элемент {0} не найден на схеме', { 0: id }));
      return;
    }
    if (!isDiagramWideFinding(element)) {
      focusFindingElement(element);
    }
  };

  const checkValidation = useCallback(() => {
    setProblemsOpen(true);
    if (save.kind !== 'saved') {
      notify('info', t('Проверяется сохранённая версия. Сначала сохраните схему.'));
      return;
    }
    setValidationNonce((value) => value + 1);
  }, [notify, save.kind]);

  // Кнопка «Проверить» в панели проблем управляет той же проверкой, что и
  // горячая клавиша: запрашивает отчёт по сохранённой версии.
  const lastValidateSignalRef = useRef(validateSignal);
  useEffect(() => {
    if (validateSignal === lastValidateSignalRef.current) {
      return;
    }
    lastValidateSignalRef.current = validateSignal;
    checkValidation();
  }, [validateSignal, checkValidation]);

  // Маркеры открытых обсуждений: цифра на элементе открывает панель.
  useEffect(() => {
    const modeler = modelerRef.current;
    if (!ready || !modeler) {
      return;
    }
    const overlays = modeler.get<OverlaysLike>('overlays');
    const registry = modeler.get<ElementRegistryLike>('elementRegistry');
    const selection = modeler.get<SelectionLike>('selection');
    overlays.remove({ type: COMMENT_OVERLAY_TYPE });
    for (const [elementId, thread] of groupOpenComments(markerComments)) {
      const element = registry.get(elementId);
      if (!element) {
        continue;
      }
      const pin = document.createElement('button');
      pin.type = 'button';
      pin.className = 'comment-pin';
      pin.textContent = String(thread.length);
      pin.title = t('{0} комментариев — открыть обсуждение', { 0: thread.length });
      pin.dataset['commentElement'] = elementId;
      pin.addEventListener('click', (event) => {
        event.stopPropagation();
        selection.select([element]);
        setCommentsOpen(true);
      });
      overlays.add(elementId, COMMENT_OVERLAY_TYPE, {
        // Лёгкое наложение на элемент делает привязку значка очевиднее.
        position: { top: -6, right: 6 },
        html: pin,
      });
    }
    return () => {
      // При размонтировании редактор уже уничтожен — трогать его сервисы нельзя.
      if (modelerRef.current === modeler) {
        overlays.remove({ type: COMMENT_OVERLAY_TYPE });
      }
    };
    // Коллаборация переимпортирует XML и пересоздаёт элементы; без revision
    // маркеры, добавленные до этого импорта, остаются в старом реестре.
  }, [markerComments, ready, revision]);

  // 4.8: значок ссылки на элементе. Открываем только безопасные URL:
  // `javascript:` и `data:` из чужого XML не должны исполняться.
  useEffect(() => {
    const modeler = modelerRef.current;
    if (!ready || !modeler) {
      return;
    }
    const overlays = modeler.get<OverlaysLike>('overlays');
    const registry = modeler.get<ElementRegistryLike>('elementRegistry');
    overlays.remove({ type: LINK_OVERLAY_TYPE });
    for (const element of registry.getAll()) {
      const link = element.businessObject.$attrs?.['bs:link'];
      if (!link || !isSafeUrl(link)) {
        continue;
      }
      const pin = document.createElement('a');
      pin.className = 'editor-link-pin';
      pin.href = link;
      pin.target = '_blank';
      pin.rel = 'noreferrer noopener';
      pin.textContent = '↗';
      pin.title = t('Открыть ссылку: {0}', { 0: link });
      pin.setAttribute('aria-label', t('Открыть ссылку: {0}', { 0: link }));
      pin.addEventListener('pointerdown', (event) => event.stopPropagation());
      pin.addEventListener('click', (event) => event.stopPropagation());
      overlays.add(element.id, LINK_OVERLAY_TYPE, {
        position: { top: -8, left: -8 },
        html: pin,
      });
    }
    return () => {
      if (modelerRef.current === modeler) {
        overlays.remove({ type: LINK_OVERLAY_TYPE });
      }
    };
  }, [ready, revision]);

  const getCanvas = useCallback((): CanvasLike | null => {
    return modelerRef.current?.get<CanvasLike>('canvas') ?? null;
  }, []);

  const pointAtPointer = useCallback(() => {
    const canvas = getCanvas();
    const host = hostRef.current;
    const pointer = pointerRef.current;
    if (!canvas || !host || !pointer) {
      return undefined;
    }
    const viewbox = canvas.viewbox();
    const rect = host.getBoundingClientRect();
    return {
      x: viewbox.x + (pointer.x - rect.left) / viewbox.scale,
      y: viewbox.y + (pointer.y - rect.top) / viewbox.scale,
    };
  }, [getCanvas]);

  const enterSubProcess = useCallback(
    (element: DiagramElement) => {
      const modeler = modelerRef.current;
      const canvas = getCanvas();
      if (!modeler || !canvas) {
        return;
      }
      // Внутренняя плоскость есть у свёрнутого подпроцесса. Развёрнутый
      // сначала сворачиваем (bpmn-js создаёт плоскость), затем входим в неё.
      let plane = canvas.findRoot(getPlaneIdFromShape(element));
      if (!plane) {
        modeler.get<ModelingLike>('modeling').toggleCollapse(element);
        plane = canvas.findRoot(getPlaneIdFromShape(element));
      }
      if (plane) {
        canvas.setRootElement(plane);
      }
    },
    [getCanvas],
  );

  const pasteAtPointer = useCallback(() => {
    const modeler = modelerRef.current;
    const canvas = getCanvas();
    if (!modeler || !canvas) {
      return;
    }
    const point = pointAtPointer();
    const copyPaste = modeler.get<CopyPasteLike>('copyPaste');
    const clipboard = modeler.get<ClipboardLike>('clipboard', false);
    const copiesPool = Object.values(clipboard?.get?.() ?? {}).some((branch) =>
      branch.some((entry) => {
        const type = entry.type ?? entry.businessObject?.$type;
        return type === 'bpmn:Participant' || type === 'bpmn:Collaboration';
      }),
    );
    const target = copiesPool ? canvas.getRootElement() : pasteTargetAt(modeler, canvas, point);
    const created = copyPaste.paste({ element: target, point });
    reparentPastedShapes(modeler, canvas, created ?? undefined);
  }, [getCanvas, pointAtPointer]);

  const duplicateSelection = useCallback(() => {
    const modeler = modelerRef.current;
    const canvas = getCanvas();
    if (!modeler || !canvas) {
      return;
    }
    const elements = modeler.get<SelectionLike>('selection').get();
    if (elements.length === 0) {
      return;
    }
    const point = pointAtPointer();
    const offset = point ? { x: point.x + 20, y: point.y + 20 } : undefined;
    const copiesPool = elements.some(
      (element) => element.type === 'bpmn:Participant' || element.type === 'bpmn:Collaboration',
    );
    const target = copiesPool ? canvas.getRootElement() : pasteTargetAt(modeler, canvas, offset);
    const created = modeler.get<CopyPasteLike>('copyPaste').duplicate(elements, {
      element: target,
      ...(offset ? { point: offset } : {}),
    });
    reparentPastedShapes(modeler, canvas, created ?? undefined);
  }, [getCanvas, pointAtPointer]);

  const appendLoopEntries = (entries: ReplaceEntry[], element: DiagramElement): ReplaceEntry[] => {
    if (!isTaskShape(element.type) || choreographyKind(element.businessObject)) {
      return entries;
    }
    const setLoop = (loopType: 'parallel' | 'sequential' | 'loop') => {
      const modeler = modelerRef.current;
      if (!modeler) {
        return;
      }
      const moddle = modeler.get<ModdleLike>('moddle');
      const bo = element.businessObject as {
        loopCharacteristics?: {
          $type?: string;
          collection?: string;
          elementVariable?: string;
        };
      };
      const current = bo.loopCharacteristics;
      const keep = current?.$type === 'bpmn:MultiInstanceLoopCharacteristics' ? current : undefined;
      const loop =
        loopType === 'loop'
          ? moddle.create('bpmn:StandardLoopCharacteristics', {})
          : moddle.create('bpmn:MultiInstanceLoopCharacteristics', {
              isSequential: loopType === 'sequential',
              collection: keep?.collection || undefined,
              elementVariable: keep?.elementVariable || undefined,
            });
      modeler
        .get<ModelingLike>('modeling')
        .updateProperties(element, { loopCharacteristics: loop });
    };
    return [
      ...entries,
      {
        label: t('Параллельный мульти-экземпляр'),
        className: 'bpmn-icon-parallel-mi-marker',
        action: () => setLoop('parallel'),
      },
      {
        label: t('Последовательный мульти-экземпляр'),
        className: 'bpmn-icon-sequential-mi-marker',
        action: () => setLoop('sequential'),
      },
      {
        label: t('Цикл'),
        className: 'bpmn-icon-loop-marker',
        action: () => setLoop('loop'),
      },
    ];
  };

  const executeAction = useCallback(
    (action: ShortcutAction) => {
      const modeler = modelerRef.current;
      if (!modeler) {
        return;
      }
      const actions = modeler.get<EditorActionsLike>('editorActions');
      switch (action) {
        case 'save':
          void persist();
          return;
        case 'validate':
          checkValidation();
          return;
        case 'undo':
        case 'redo':
        case 'copy':
        case 'cut':
        case 'delete':
        case 'selectAll':
          actions.trigger(action === 'delete' ? 'removeSelection' : action);
          return;
        case 'duplicate':
          duplicateSelection();
          return;
        case 'paste':
          pasteAtPointer();
          return;
        case 'zoomIn':
          actions.trigger('stepZoom', { value: 1 });
          return;
        case 'zoomOut':
          actions.trigger('stepZoom', { value: -1 });
          return;
        case 'fit':
          getCanvas()?.zoom('fit-viewport');
          return;
        case 'toggleMinimap': {
          const minimap = modeler.get<MinimapLike>('minimap');
          minimap.toggle();
          setMinimapOpen(minimap.isOpen());
          return;
        }
        case 'simulation':
        case 'simulationRestart':
          // Alt+Q запускает прогон сразу: панель не должна ждать нажатия «Запустить».
          setSimulationOpen(true);
          void runSimulation({}, simulationVariables.variables);
          return;
        case 'comments':
          setCommentsOpen((value) => !value);
          return;
        case 'autoLayout':
          setAutoLayout((current) => {
            const next = !current;
            if (next) {
              clearAllPanelLayouts(diagramId);
            }
            return next;
          });
          return;
        case 'settings':
          onSettingsOpen();
          return;
        case 'editLabel': {
          const element = modeler.get<SelectionLike>('selection').get()[0];
          if (element) {
            modeler.get<DirectEditingLike>('directEditing').activate(element);
          }
          return;
        }
        case 'changeType': {
          const element = modeler.get<SelectionLike>('selection').get()[0];
          const provider = modeler.get<ReplaceMenuProviderLike>('replaceMenuProvider', false);
          if (!element || !provider || choreographyKind(element.businessObject)) {
            return;
          }
          try {
            const entries = appendLoopEntries(
              replaceEntryList(provider.getPopupMenuEntries(element), element),
              element,
            );
            if (entries.length > 0) {
              const point = pointerRef.current ?? { x: 240, y: 160 };
              setMenu(null);
              setReplaceInline(false);
              setReplaceMenu({ x: point.x, y: point.y, entries });
            }
          } catch {
            // Для типов без замены меню не открываем.
          }
          return;
        }
        case 'toggleDefaultFlow': {
          const element = modeler.get<SelectionLike>('selection').get()[0];
          const source = element?.source;
          if (!element || !source || !source.type.endsWith('Gateway')) {
            return;
          }
          const current = source.businessObject.default as { id?: string } | undefined;
          const isDefault =
            current === element.businessObject || current?.id === element.businessObject.id;
          modeler.get<ModelingLike>('modeling').updateProperties(source, {
            default: isDefault ? undefined : element.businessObject,
          });
          return;
        }
      }
    },
    [
      checkValidation,
      diagramId,
      duplicateSelection,
      getCanvas,
      onSettingsOpen,
      pasteAtPointer,
      persist,
      runSimulation,
      simulationVariables.variables,
    ],
  );

  // Горячие клавиши перехватываются до bpmn-js: так переназначение реально работает.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (overlayOpenRef.current) {
        return;
      }
      const target = event.target;
      const editable =
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      const active = shortcutsRef.current;
      for (const [action, combo] of Object.entries(EDITOR_BUILTIN_COMBOS) as [
        ShortcutAction,
        string,
      ][]) {
        if (editable && action !== 'save') {
          continue;
        }
        if (active[action] !== combo && matchesCombo(event, combo)) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }

      for (const definition of SHORTCUT_DEFINITIONS) {
        if (!matchesCombo(event, active[definition.action])) {
          continue;
        }
        if (editable && definition.action !== 'save') {
          continue;
        }
        event.preventDefault();
        event.stopPropagation();
        executeAction(definition.action);
        return;
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [executeAction]);

  const setElementsLocked = useCallback((elements: DiagramElement[], locked: boolean) => {
    const modeler = modelerRef.current;
    if (!modeler) {
      return;
    }
    const items = elements
      .filter((element) => element.di)
      .map((element) => ({
        element,
        moddleElement: element.di as unknown as DiProperties,
        properties: { locked: locked ? true : undefined },
      }));
    if (items.length === 0) {
      return;
    }
    modeler.get<CommandStackLike>('commandStack').execute('elements.updateModdleProperties', {
      items,
    });
  }, []);

  const applyPatch = useCallback((patch: InspectorPatch) => {
    const modeler = modelerRef.current;
    const element = selectedRef.current;
    if (!modeler || !element) {
      return;
    }
    const modeling = modeler.get<ModelingLike>('modeling');
    const moddle = modeler.get<ModdleLike>('moddle');
    const bo = element.businessObject;
    const props: Record<string, unknown> = {};

    if (patch.name !== undefined) {
      props['name'] = patch.name || undefined;
    }
    if (patch.id !== undefined) {
      props['id'] = patch.id;
    }
    if (patch.documentation !== undefined) {
      props['documentation'] = patch.documentation
        ? [moddle.create('bpmn:Documentation', { text: patch.documentation })]
        : [];
    }
    if (patch.link !== undefined) {
      const link = patch.link.trim();
      writeChoreographyAttrs(modeler, element, { 'bs:link': link || undefined });
    }
    if (patch.markdown !== undefined && bo.$type === 'bpmn:TextAnnotation') {
      const markdown = patch.markdown.trim() ? patch.markdown : '';
      const commandStack = modeler.get<CommandStackLike>('commandStack');
      const note = isAnnotationNote(bo);
      annotationMarkdownSyncRef.current = element.id;
      try {
        if (!note) {
          // Стандартный комментарий BPMN: меняем только plain-text `text`.
          // LabelBehavior пересчитает высоту, а `bs:markdown` не появится.
          commandStack.execute('element.updateModdleProperties', {
            element,
            moddleElement: bo,
            properties: { text: markdown },
          });
        } else {
          // `bs:markdown` пишем в `$attrs`, а не через моддл-расширение: иначе
          // bpmn-js сериализует заметку как `<bpmn:TextAnnotation>` и XSD её
          // отклоняет. Обёртка get/set делает запись одной командой undo вместе
          // с plain-text fallback в `bpmn:text`.
          const attrs = (bo.$attrs ??= {});
          const target = {
            get: (name: string) => (name === 'text' ? bo.text : attrs[name]),
            set: (name: string, value: unknown) => {
              if (name === 'text') {
                bo.text = typeof value === 'string' ? value : undefined;
                return;
              }
              if (name === 'bs:markdown') {
                attrs[name] = typeof value === 'string' ? value : '';
                return;
              }
              if (value === undefined || value === '') {
                delete attrs[name];
              } else {
                attrs[name] = String(value);
              }
            },
          };
          commandStack.execute('element.updateModdleProperties', {
            element,
            moddleElement: target,
            properties: {
              text: markdown ? markdownToPlainText(markdown) : '',
              'bs:markdown': markdown || '',
            },
          });
        }
      } finally {
        annotationMarkdownSyncRef.current = null;
      }
    }
    if (choreographyKind(bo)) {
      const attrsPatch: Record<string, string | undefined> = {};
      if (patch.choreographyTaskParticipants !== undefined) {
        const next = patch.choreographyTaskParticipants.filter((participant) => participant.id);
        if (next.length >= 2) {
          attrsPatch[CHOREO_PARTICIPANTS_ATTR] = JSON.stringify(next);
          const initiator = bo.$attrs?.[CHOREO_INITIATOR_ATTR];
          if (!next.some((participant) => participant.id === initiator)) {
            attrsPatch[CHOREO_INITIATOR_ATTR] = next[0]?.id;
          }
        }
      }
      if (patch.choreographyInitiator !== undefined) {
        attrsPatch[CHOREO_INITIATOR_ATTR] = patch.choreographyInitiator || undefined;
      }
      if (
        patch.choreographyInitiatingMessage !== undefined ||
        patch.choreographyResponseMessage !== undefined
      ) {
        const current = readChoreographyMessages(bo);
        const initiating = current.find((message) => message.kind === 'initiating');
        const response = current.find((message) => message.kind === 'response');
        const taskId = bo.id ?? element.id;
        const initiatingName = patch.choreographyInitiatingMessage ?? initiating?.name ?? '';
        const responseName = patch.choreographyResponseMessage ?? response?.name ?? '';
        const messages: ChoreographyMessage[] = [
          {
            flowId: initiating?.flowId || `${taskId}_MessageFlow_1`,
            messageId: initiating?.messageId || `Message_${taskId}_1`,
            name: initiatingName,
            kind: 'initiating',
          },
        ];
        if (responseName.trim()) {
          messages.push({
            flowId: response?.flowId || `${taskId}_MessageFlow_2`,
            messageId: response?.messageId || `Message_${taskId}_2`,
            name: responseName,
            kind: 'response',
          });
        }
        attrsPatch[CHOREO_MESSAGES_ATTR] = JSON.stringify(messages);
        attrsPatch[CHOREO_MESSAGE_FLOWS_ATTR] = messages.map((message) => message.flowId).join(',');
      }
      if (Object.keys(attrsPatch).length > 0) {
        writeChoreographyAttrs(modeler, element, attrsPatch);
      }
    }
    if (patch.assignee !== undefined) {
      props['assignee'] = patch.assignee || undefined;
    }
    if (patch.candidateGroups !== undefined) {
      props['candidateGroups'] = patch.candidateGroups || undefined;
    }
    if (patch.script !== undefined) {
      props['script'] = patch.script || undefined;
    }
    if (patch.scriptFormat !== undefined) {
      props['scriptFormat'] = patch.scriptFormat || undefined;
    }
    if (patch.isForCompensation !== undefined) {
      props['isForCompensation'] = patch.isForCompensation || undefined;
    }
    if (patch.condition !== undefined) {
      props['conditionExpression'] = patch.condition
        ? moddle.create('bpmn:Expression', { body: patch.condition })
        : undefined;
    }
    if (patch.loopType !== undefined) {
      const current = bo.loopCharacteristics;
      const keepCollection =
        current?.$type === 'bpmn:MultiInstanceLoopCharacteristics' ? current : undefined;
      if (patch.loopType === 'none') {
        props['loopCharacteristics'] = undefined;
      } else if (patch.loopType === 'loop') {
        props['loopCharacteristics'] = moddle.create('bpmn:StandardLoopCharacteristics', {});
      } else {
        props['loopCharacteristics'] = moddle.create('bpmn:MultiInstanceLoopCharacteristics', {
          isSequential: patch.loopType === 'sequential',
          collection: keepCollection?.collection || undefined,
          elementVariable: keepCollection?.elementVariable || undefined,
        });
      }
    }
    if (
      patch.isMultiInstance !== undefined ||
      patch.isSequential !== undefined ||
      patch.collection !== undefined ||
      patch.elementVariable !== undefined
    ) {
      const current = bo.loopCharacteristics;
      const currentMi =
        current?.$type === 'bpmn:MultiInstanceLoopCharacteristics' ? current : undefined;
      if (patch.isMultiInstance === false) {
        props['loopCharacteristics'] = undefined;
      } else if (current || patch.isMultiInstance) {
        props['loopCharacteristics'] = moddle.create('bpmn:MultiInstanceLoopCharacteristics', {
          isSequential: patch.isSequential ?? currentMi?.isSequential ?? false,
          collection: (patch.collection ?? currentMi?.collection) || undefined,
          elementVariable: (patch.elementVariable ?? currentMi?.elementVariable) || undefined,
        });
      }
    }
    if (patch.isExpanded !== undefined && isSubProcessType(element.type)) {
      const expanded = element.di?.isExpanded ?? true;
      if (expanded !== patch.isExpanded) {
        modeling.toggleCollapse(element);
      }
    }
    if (patch.isDefaultFlow !== undefined && element.source) {
      modeling.updateProperties(element.source, {
        default: patch.isDefaultFlow ? bo : undefined,
      });
    }
    if (patch.fillColor !== undefined || patch.strokeColor !== undefined) {
      const colors: { fill?: string; stroke?: string } = {};
      if (patch.fillColor !== undefined) {
        colors.fill = patch.fillColor || undefined;
      }
      if (patch.strokeColor !== undefined) {
        colors.stroke = patch.strokeColor || undefined;
      }
      modeling.setColor([element], colors);
    }

    const styleAttrs = toStyleAttributes(patch);
    if (Object.keys(styleAttrs).length > 0 && element.di) {
      modeler.get<CommandStackLike>('commandStack').execute('element.updateModdleProperties', {
        element,
        moddleElement: element.di,
        properties: styleAttrs,
      });
    }
    if (patch.customProperties) {
      const moddle = modeler.get<ModdleLike>('moddle');
      const clean = patch.customProperties
        .map((property) => ({
          name: property.name.trim(),
          value: property.value,
          type: attributeTypeForXml(property.type),
        }))
        .filter((property) => property.name !== '');
      const values = (bo.extensionElements?.values ?? []).filter(
        (value) => value.$type !== 'camunda:Properties',
      );
      if (clean.length > 0) {
        const properties = clean.map((property) => {
          const element = moddle.create('camunda:Property', {
            name: property.name,
            value: property.value,
          }) as ModdleProperty;
          if (property.type) {
            // `bs:type` хранится в `$attrs`: моддл-расширение на
            // `camunda:Property` ломало сериализацию тега (`Property` вместо
            // `property`), и Camunda Modeler не понимал такой XML.
            (element.$attrs as Record<string, string>)['bs:type'] = property.type;
          }
          return element;
        });
        values.push(
          moddle.create('camunda:Properties', {
            values: properties,
          }) as ModdleProperty,
        );
      }
      // Всегда новый объект: мутация старого не попадает в историю команд,
      // и undo не возвращает прежний набор свойств.
      props.extensionElements =
        values.length > 0 ? moddle.create('bpmn:ExtensionElements', { values }) : undefined;
    }
    if (Object.keys(props).length > 0) {
      modeling.updateProperties(element, props);
    }
    setRevision((value) => value + 1);
  }, []);

  const saveDefaultStyleForSelected = useCallback(() => {
    const element = selectedRef.current;
    if (!element) {
      return;
    }
    const style: ElementStyle = {};
    const fill = manualFill(element.di);
    const stroke = manualStroke(element.di);
    if (fill) {
      style.fill = fill;
    }
    if (stroke) {
      style.stroke = stroke;
    }
    const next = withDefaultStyle(styleDefaultsRef.current, element.businessObject.$type, style);
    setStyleDefaults(next);
    saveStyleDefaults(next);
  }, []);

  const clearDefaultStyleForSelected = useCallback(() => {
    const element = selectedRef.current;
    if (!element) {
      return;
    }
    const next = clearDefaultStyle(styleDefaultsRef.current, element.businessObject.$type);
    setStyleDefaults(next);
    saveStyleDefaults(next);
  }, []);

  const openContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    const modeler = modelerRef.current;
    const host = hostRef.current;
    if (!modeler || !host) {
      return;
    }
    pointerRef.current = { x: event.clientX, y: event.clientY };

    const registry = modeler.get<ElementRegistryLike>('elementRegistry');
    const selection = modeler.get<SelectionLike>('selection');
    const clipboard = modeler.get<ClipboardLike>('clipboard', false);
    const modeling = modeler.get<ModelingLike>('modeling');
    const actions = modeler.get<EditorActionsLike>('editorActions');
    const directEditing = modeler.get<DirectEditingLike>('directEditing', false);
    const wasEditingLabel =
      event.target instanceof Element &&
      event.target.closest('.djs-direct-editing-parent') !== null;
    if (wasEditingLabel && directEditing?.isActive()) {
      directEditing.cancel();
    }
    const target =
      findElementAt(event.target, registry) ??
      (wasEditingLabel && selection.get().length === 1 ? (selection.get()[0] ?? null) : null);
    const canPaste = !(clipboard?.isEmpty() ?? true);
    const hint = (action: ShortcutAction) => formatCombo(shortcuts[action]);

    let items: ContextMenuItem[];

    if (target) {
      if (!selection.get().includes(target)) {
        selection.select([target]);
      }
      const isParticipant = target.type === 'bpmn:Participant';
      const isLane = target.type === 'bpmn:Lane';
      const isSubProcess = isSubProcessType(target.type);
      const selectedShapes = selection.get().filter((element) => !element.waypoints && element.di);
      const lockTargets =
        !target.waypoints && selectedShapes.includes(target) ? selectedShapes : [target];
      const allLocked = lockTargets.every((element) => isElementLocked(element.di));
      const lockLabel =
        lockTargets.length > 1
          ? allLocked
            ? t('Открепить выбранные ({0})', { 0: lockTargets.length })
            : t('Закрепить выбранные ({0})', { 0: lockTargets.length })
          : allLocked
            ? t('Открепить элемент')
            : t('Закрепить элемент');
      const replaceProvider = modeler.get<ReplaceMenuProviderLike>('replaceMenuProvider', false);
      let replaceEntries: ReplaceEntry[] = [];
      try {
        replaceEntries = replaceEntryList(
          replaceProvider?.getPopupMenuEntries(target) ?? {},
          target,
        );
      } catch {
        replaceEntries = [];
      }
      // Хореография — отдельный класс элементов: менять её тип на задачу
      // процесса (и наоборот) нельзя.
      if (choreographyKind(target.businessObject)) {
        replaceEntries = [];
      }
      replaceEntries = appendLoopEntries(replaceEntries, target);

      items = [
        {
          id: 'rename',
          label: t('Переименовать'),
          hint: hint('editLabel'),
          onSelect: () => modeler.get<DirectEditingLike>('directEditing').activate(target),
        },
        {
          id: 'properties',
          label: t('Свойства элемента'),
          onSelect: () => {
            selection.select([target]);
            setInspectorOpen(true);
            window.requestAnimationFrame(() => {
              document
                .querySelector<HTMLElement>('.inspector')
                ?.scrollIntoView({ block: 'nearest' });
            });
          },
        },
        {
          id: 'comment',
          label: t('Добавить комментарий'),
          icon: '💬',
          disabled: target.type === 'label',
          onSelect: () => {
            selection.select([target]);
            setCommentsOpen(true);
            window.setTimeout(() => {
              document.querySelector<HTMLTextAreaElement>('.comments-panel__input')?.focus();
            }, 0);
          },
        },
        ...(target.waypoints
          ? []
          : [
              {
                id: 'lock',
                label: lockLabel,
                onSelect: () => setElementsLocked(lockTargets, !allLocked),
              },
            ]),
        { id: 'sep-1', label: '', separator: true },
        {
          id: 'duplicate',
          label: t('Дублировать'),
          hint: hint('duplicate'),
          onSelect: () => executeAction('duplicate'),
        },
        {
          id: 'copy',
          label: t('Копировать'),
          hint: hint('copy'),
          onSelect: () => executeAction('copy'),
        },
        {
          id: 'paste',
          label: t('Вставить'),
          hint: hint('paste'),
          disabled: !canPaste,
          onSelect: () => pasteAtPointer(),
        },
      ];

      if (!target.waypoints && isTaskShape(target.type)) {
        items.push({
          id: 'add-boundary-event',
          label: t('Добавить граничное событие'),
          icon: '◌',
          onSelect: () => {
            try {
              const replace = modeler.get<BpmnReplaceLike>('bpmnReplace', false);
              if (!replace) {
                throw new Error(t('bpmnReplace недоступен'));
              }
              const event = modeling.createShape(
                { type: 'bpmn:IntermediateThrowEvent' },
                boundaryEventPosition(target),
                target.parent ?? target,
              );
              const boundary = replace.replaceElement(
                event,
                { type: 'bpmn:BoundaryEvent', host: target },
                { layoutConnection: false },
              );
              modeling.updateAttachment(boundary, target);
              if (boundaryEventSettings.compact) {
                // Ресайз событий может быть выключен настройкой, поэтому
                // разрешаем его только на время программного уменьшения.
                const previousOthers = resizePermissions.others;
                resizePermissions.others = true;
                try {
                  const size = 18;
                  modeling.resizeShape(boundary, {
                    x: (target.x ?? 0) + (target.width ?? 100) - size / 2,
                    y: (target.y ?? 0) + (target.height ?? 80) / 2 - size / 2,
                    width: size,
                    height: size,
                  });
                } finally {
                  resizePermissions.others = previousOthers;
                }
              }
              selection.select([boundary]);
            } catch {
              notify('error', t('Не удалось создать граничное событие'));
            }
          },
        });
      }

      // Настройка выключена: палитра не показывается сразу, но остаётся
      // доступной пунктом «Сменить тип».
      if (replaceEntries.length > 0 && !typePaletteEnabled) {
        items.push({
          id: 'replace',
          label: t('Сменить тип'),
          icon: '⟳',
          keepOpen: true,
          onSelect: () => {
            setMenu(null);
            setReplaceInline(false);
            setReplaceMenu({
              x: event.clientX,
              y: event.clientY,
              entries: replaceEntries,
            });
          },
        });
      }

      const isDirectedFlow =
        target.type === 'bpmn:SequenceFlow' || target.type === 'bpmn:MessageFlow';
      const flowSource = target.source;
      const flowTarget = target.target;
      if (isDirectedFlow && flowSource && flowTarget) {
        items.push({
          id: 'reverse-flow',
          label: t('Изменить направление'),
          onSelect: () => modeling.reconnect(target, flowTarget, flowSource),
        });
        if (flowSource.type.endsWith('Gateway')) {
          const current = flowSource.businessObject.default as { id?: string } | undefined;
          const isDefault =
            current === target.businessObject || current?.id === target.businessObject.id;
          items.push({
            id: 'default-flow',
            label: isDefault ? t('Снять поток по умолчанию') : t('Сделать потоком по умолчанию'),
            icon: isDefault ? '★' : '☆',
            hint: hint('toggleDefaultFlow'),
            onSelect: () => applyPatch({ isDefaultFlow: !isDefault }),
          });
        }
      }

      // Связь данных меняет направление сменой концов: тип ассоциации
      // выбирается по правилам BPMN (входная ↔ выходная).
      const isDataReference = (element: DiagramElement) =>
        element.type === 'bpmn:DataObjectReference' || element.type === 'bpmn:DataStoreReference';
      const isDataAssociation =
        target.type === 'bpmn:DataInputAssociation' || target.type === 'bpmn:DataOutputAssociation';
      const dataSource = target.source;
      const dataTarget = target.target;
      if (isDataAssociation && dataSource && dataTarget) {
        // Менять направление можно только у пары «источник данных — задача»:
        // события не принимают входные данные и не отдают выходные.
        const dataEnd = isDataReference(dataSource) ? dataSource : dataTarget;
        const activityEnd = dataEnd === dataSource ? dataTarget : dataSource;
        const canReverse =
          isDataReference(dataSource) !== isDataReference(dataTarget) &&
          isDataReference(dataEnd) &&
          !activityEnd.type.endsWith('Event');
        if (canReverse) {
          items.push({
            id: 'reverse-data-association',
            label: t('Изменить направление'),
            onSelect: () => {
              try {
                const type =
                  target.type === 'bpmn:DataInputAssociation'
                    ? 'bpmn:DataOutputAssociation'
                    : 'bpmn:DataInputAssociation';
                // Сначала создаём обратную связь: если правила BPMN её не
                // разрешат, исходная связь останется на месте.
                const connection = modeling.connect(dataTarget, dataSource, { type });
                modeling.removeElements([target]);
                selection.select([connection]);
              } catch {
                notify('error', t('Не удалось изменить направление'));
              }
            },
          });
        }
      }

      if (!target.waypoints) {
        items.push(
          {
            id: 'reset-formatting',
            label: t('Сбросить форматирование'),
            onSelect: () =>
              applyPatch({
                fontFamily: '',
                fontSize: '',
                fontColor: '',
                isBold: false,
                isItalic: false,
                textAlign: '',
                textVerticalAlign: '',
                textDirection: '',
                opacity: '',
                strokeWidth: '',
                strokeStyle: '',
                fillColor: '',
                strokeColor: '',
              }),
          },
          {
            id: 'reset-size',
            label: t('Сбросить размер'),
            disabled: !defaultShapeSize(target),
            onSelect: () => {
              const size = defaultShapeSize(target);
              if (!size || typeof target.x !== 'number' || typeof target.y !== 'number') {
                return;
              }
              const centerX = target.x + (target.width ?? size.width) / 2;
              const centerY = target.y + (target.height ?? size.height) / 2;
              modeling.resizeShape(target, {
                x: centerX - size.width / 2,
                y: centerY - size.height / 2,
                width: size.width,
                height: size.height,
              });
            },
          },
        );
      }

      const sourceBounds = shapeBounds(target.source);
      const targetBounds = shapeBounds(target.target);
      if (target.waypoints && sourceBounds && targetBounds) {
        const waypoints = target.waypoints as { x: number; y: number }[];
        items.push({
          id: 'connection-anchors',
          label: t('Точки примыкания…'),
          onSelect: () =>
            setAnchorEditor({
              connection: target,
              source: closestSide(sourceBounds, waypoints[0]!),
              target: closestSide(targetBounds, waypoints[waypoints.length - 1]!),
            }),
        });
      }

      if (selection.get().length > 1) {
        items.push(
          { id: 'sep-align', label: '', separator: true },
          {
            id: 'align-left',
            label: t('Выровнять по левому краю'),
            onSelect: () => actions.trigger('alignElements', { type: 'left' }),
          },
          {
            id: 'align-center',
            label: t('Выровнять по центру'),
            onSelect: () => actions.trigger('alignElements', { type: 'center' }),
          },
          {
            id: 'align-top',
            label: t('Выровнять по верху'),
            onSelect: () => actions.trigger('alignElements', { type: 'top' }),
          },
          {
            id: 'distribute-x',
            label: t('Распределить по горизонтали'),
            onSelect: () => actions.trigger('distributeElements', { type: 'horizontal' }),
          },
          {
            id: 'distribute-y',
            label: t('Распределить по вертикали'),
            onSelect: () => actions.trigger('distributeElements', { type: 'vertical' }),
          },
        );
      }

      if (isParticipant) {
        items.push({
          id: 'add-lane',
          label: t('Добавить дорожку'),
          onSelect: () => {
            modeling.addLane(target, 'bottom');
          },
        });
        items.push({
          id: 'add-stage',
          label:
            stageForPool(stages, target.id).length > 0 ? t('Добавить этап') : t('Включить этапы'),
          onSelect: () => {
            if (stageForPool(stages, target.id).length > 0) {
              addStageToPool(target.id);
            } else {
              togglePoolStages(target.id, true);
            }
          },
        });
      }
      if (isLane) {
        const laneSiblings = registry
          .getAll()
          .filter(
            (element) =>
              element.type === 'bpmn:Lane' &&
              element.businessObject?.$parent === target.businessObject.$parent &&
              typeof element.x === 'number' &&
              typeof element.y === 'number' &&
              typeof element.width === 'number' &&
              typeof element.height === 'number',
          );
        if (laneSiblings.length > 1) {
          const lanePlan = (step: -1 | 1) =>
            planLaneMove(
              laneSiblings.map((element) =>
                laneGeometry({
                  id: element.id,
                  x: element.x!,
                  y: element.y!,
                  width: element.width!,
                  height: element.height!,
                  di: element.di,
                }),
              ),
              target.id,
              step,
            );
          const horizontalLane = isHorizontalLane(target);
          items.push(
            {
              id: 'move-lane-up',
              label: horizontalLane
                ? t('Переместить дорожку выше')
                : t('Переместить дорожку левее'),
              icon: horizontalLane ? '↑' : '←',
              disabled: lanePlan(-1) === null,
              onSelect: () => {
                modeler.get<CommandStackLike>('commandStack').execute('lane.reorder', {
                  shape: target,
                  step: -1,
                });
              },
            },
            {
              id: 'move-lane-down',
              label: horizontalLane
                ? t('Переместить дорожку ниже')
                : t('Переместить дорожку правее'),
              icon: horizontalLane ? '↓' : '→',
              disabled: lanePlan(1) === null,
              onSelect: () => {
                modeler.get<CommandStackLike>('commandStack').execute('lane.reorder', {
                  shape: target,
                  step: 1,
                });
              },
            },
          );
        }
        items.push({
          id: 'remove-lane',
          label: t('Удалить дорожку'),
          danger: true,
          onSelect: () => modeling.removeElements([target]),
        });
      }
      if (isSubProcess) {
        items.push({
          id: 'toggle-collapse',
          label:
            target.di?.isExpanded === false ? t('Развернуть подпроцесс') : t('Свернуть подпроцесс'),
          onSelect: () => modeling.toggleCollapse(target),
        });
        items.push({
          id: 'enter-subprocess',
          label: t('Войти внутрь'),
          onSelect: () => enterSubProcess(target),
        });
      }

      items.push(
        { id: 'sep-2', label: '', separator: true },
        {
          id: 'delete',
          label: t('Удалить'),
          hint: hint('delete'),
          danger: true,
          onSelect: () => executeAction('delete'),
        },
      );

      // Палитра смены типа открывается сразу вместе с ПКМ-меню (1.5.8).
      if (replaceEntries.length > 0 && typePaletteEnabled) {
        setReplaceInline(true);
        setReplaceMenu({ x: event.clientX, y: event.clientY, entries: replaceEntries });
      } else {
        setReplaceInline(false);
        setReplaceMenu(null);
      }
    } else {
      setReplaceInline(false);
      setReplaceMenu(null);
      items = [
        {
          id: 'paste',
          label: t('Вставить'),
          hint: hint('paste'),
          disabled: !canPaste,
          onSelect: () => pasteAtPointer(),
        },
        {
          id: 'select-all',
          label: t('Выделить всё'),
          hint: hint('selectAll'),
          onSelect: () => executeAction('selectAll'),
        },
        { id: 'sep-1', label: '', separator: true },
        {
          id: 'fit',
          label: t('Вписать диаграмму'),
          hint: hint('fit'),
          onSelect: () => executeAction('fit'),
        },
        {
          id: 'minimap',
          label: minimapOpen ? t('Скрыть мини-карту') : t('Показать мини-карту'),
          hint: hint('toggleMinimap'),
          onSelect: () => executeAction('toggleMinimap'),
        },
        { id: 'sep-2', label: '', separator: true },
        {
          id: 'undo',
          label: t('Отменить'),
          hint: hint('undo'),
          disabled: !canUndo,
          onSelect: () => executeAction('undo'),
        },
        {
          id: 'redo',
          label: t('Повторить'),
          hint: hint('redo'),
          disabled: !canRedo,
          onSelect: () => executeAction('redo'),
        },
        { id: 'sep-3', label: '', separator: true },
        {
          id: 'shortcuts',
          label: t('Настройки…'),
          hint: hint('settings'),
          onSelect: () => onSettingsOpen(),
        },
      ];
    }

    setMenu({ x: event.clientX, y: event.clientY, items });
  };

  const restoreDraft = async () => {
    const modeler = modelerRef.current;
    if (!modeler || !draft) {
      return;
    }
    try {
      const prepared = prepareForModeler(draft.xml);
      setChoreographyDiagram(prepared.choreography);
      await modeler.importXML(prepared.xml);
      rebuildPalette(modeler);
      const canvas = modeler.get<CanvasLike>('canvas');
      canvas.zoom('fit-viewport');
      setMinimapOpen(modeler.get<MinimapLike>('minimap').isOpen());
      // Черновик открывается так же, как схема с сервера: иначе тема, полосы
      // этапов и разрешения на размер остаются от прежнего документа, а
      // раскраска не применяется — схема выглядит чёрно-белой до перезагрузки.
      const stored = readDiagramSettings(findDefinitions(modeler), resizeDefaultsRef.current);
      const storedTheme = stored.theme ?? defaultThemeRef.current;
      themeRef.current = storedTheme;
      setThemeId(storedTheme);
      setCanvasTheme(currentTheme());
      setStages(stored.stages ?? []);
      resizePermissions.tasks = stored.resizeTasks;
      resizePermissions.others = stored.resizeOthers;
      boundaryEventSettings.compact = stored.compactBoundaryEvents;
      setResizeSettings({
        tasks: stored.resizeTasks,
        others: stored.resizeOthers,
        compactBoundaryEvents: stored.compactBoundaryEvents,
      });
      setViewbox(canvas.viewbox());
      const normalized = normalizeImportedLaneBounds(modeler);
      const normalizedAssociations = normalizeImportedAssociations(modeler);
      applyAllStyles(modeler);
      localNormalizedRef.current = normalized || normalizedAssociations;
      setReady(true);
      setDraft(null);
      setSave({ kind: 'dirty' });
      etagRef.current = draft.etag;
      const unknownTypes = unknownCustomTypeIds(modeler);
      if (unknownTypes.length > 0) {
        notify(
          'info',
          t('Неизвестные свои типы: {0}. Узлы сохранены как стандартные BPMN-элементы.', {
            0: unknownTypes.join(', '),
          }),
        );
      }
      scheduleLocalDraft();
      void persist();
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : t('черновик не открылся'));
    }
  };

  const discardDraft = () => {
    void clearLocalDraft(diagramId);
    setDraft(null);
  };

  const definitions = modelerRef.current ? findDefinitions(modelerRef.current) : undefined;
  const selectedInspector = selected ? toInspector(selected, definitions) : null;
  const choreographyParticipantsDoc = readChoreographyParticipantRegistry(definitions);
  const selectedPoolStages =
    selected?.type === 'bpmn:Participant' ? stageForPool(stages, selected.id) : [];
  const addTextAnnotation = () => {
    const modeler = modelerRef.current;
    if (!modeler) {
      return;
    }
    const factory = modeler.get<ElementFactoryLike>('elementFactory');
    const shape = factory.createShape({
      type: 'bpmn:TextAnnotation',
      width: 160,
      height: 40,
    });
    // Маркер заметки FLOC: без него TextAnnotation считается обычным
    // комментарием BPMN со скобкой.
    if (shape.businessObject.$attrs) {
      shape.businessObject.$attrs['bs:markdown'] = '';
    }
    const source = selectedRef.current;
    let created: DiagramElement;
    try {
      if (source && source.type !== 'bpmn:TextAnnotation' && source.type !== 'label') {
        created = modeler.get<AutoPlaceLike>('autoPlace').append(source, shape);
      } else {
        const canvas = modeler.get<CanvasLike>('canvas');
        const viewbox = canvas.viewbox();
        created = modeler.get<ModelingLike>('modeling').createShape(
          shape,
          {
            x: viewbox.x + viewbox.width / 2 - 80,
            y: viewbox.y + viewbox.height / 2 - 20,
          },
          canvas.getRootElement(),
        );
      }
    } catch {
      notify('error', t('Не удалось добавить заметку. Выберите элемент процесса и повторите.'));
      return;
    }
    modeler.get<CanvasLike>('canvas').scrollToElement(created, 80);
    modeler.get<SelectionLike>('selection').select([created]);
    setInspectorOpen(true);
    notify(
      'info',
      t('Заметка добавлена. Введите текст в «Свойствах» — Markdown отформатируется на холсте.'),
    );
  };

  const renameChoreographyParticipant = (name: string) => {
    const modeler = modelerRef.current;
    if (!modeler || !participantEditor) {
      return;
    }
    const definitionsNode = findDefinitions(modeler);
    const registry = readChoreographyParticipantRegistry(definitionsNode);
    const next = registry.map((participant) =>
      participant.id === participantEditor.id ? { ...participant, name } : participant,
    );
    setParticipantEditor(null);
    saveChoreographyParticipants(next);
  };

  const saveChoreographyParticipants = (next: ChoreographyParticipant[]) => {
    const modeler = modelerRef.current;
    if (!modeler) {
      return;
    }
    const definitionsNode = findDefinitions(modeler);
    if (definitionsNode) {
      const attrs = (definitionsNode.$attrs ??= {});
      attrs[CHOREO_REGISTRY_ATTR] = JSON.stringify(next);
    }
    const registry = modeler.get<ElementRegistryLike>('elementRegistry');
    for (const element of registry.getAll()) {
      const bo = element.businessObject;
      if (!choreographyKind(bo)) {
        continue;
      }
      const own = readChoreographyParticipants(bo);
      const merged = own
        .map((participant) => next.find((item) => item.id === participant.id))
        .filter((participant): participant is ChoreographyParticipant => Boolean(participant));
      for (const participant of next) {
        if (merged.length >= 2) {
          break;
        }
        if (!merged.some((item) => item.id === participant.id)) {
          merged.push(participant);
        }
      }
      if (merged.length < 2) {
        continue;
      }
      const currentInitiator = bo.$attrs?.[CHOREO_INITIATOR_ATTR];
      const initiator = merged.some((item) => item.id === currentInitiator)
        ? currentInitiator
        : merged[0]?.id;
      writeChoreographyAttrs(modeler, element, {
        [CHOREO_PARTICIPANTS_ATTR]: JSON.stringify(merged),
        [CHOREO_INITIATOR_ATTR]: initiator,
      });
    }
    setChoreographyContext(true, next);
    rebuildPalette(modeler);
    setParticipantsOpen(false);
    setRevision((value) => value + 1);
    setSave({ kind: 'dirty' });
    scheduleLocalDraft();
    scheduleServerSave();
    notify('success', t('Участников хореографии: {0}', { 0: next.length }));
  };

  const saveCustomTypeSet = (next: CustomType[]) => {
    persistCustomTypes(next);
    setCustomTypes(next);
    setCustomTypesOpen(false);
    // Провайдер читает реестр при каждой сборке, а публичного метода
    // обновления у палитры нет — пересобираем её внутренним вызовом.
    modelerRef.current?.get<{ _rebuild?: () => void }>('palette')._rebuild?.();
    setRevision((value) => value + 1);
    notify('success', t('Своих типов в палитре: {0}', { 0: next.length }));
  };

  const presenceOthers = presence.participants.filter(
    (participant) => participant.connection_id !== presence.selfId,
  );

  return (
    <div className="workspace">
      {headerActions
        ? createPortal(
            <div className="page-head__save" role="group" aria-label={t('Сохранение')}>
              {save.kind === 'saved' ? (
                <span
                  className="app-topbar__saved"
                  title={t('сохранено')}
                  aria-label={t('сохранено')}
                />
              ) : (
                <SaveBadge state={save} />
              )}
              <button
                type="button"
                className="btn btn--ghost app-topbar__icon-button"
                title={t('Сохранить ({0})', { 0: formatCombo(shortcuts.save) })}
                aria-label={t('Сохранить')}
                disabled={save.kind === 'saved' || save.kind === 'saving'}
                onClick={() => executeAction('save')}
              >
                <span aria-hidden="true">💾</span>
              </button>
              <button
                type="button"
                className="btn btn--ghost app-topbar__icon-button"
                title={t('Экспорт диаграммы')}
                aria-label={t('Экспорт')}
                onClick={() => {
                  setExportError(null);
                  setExportOpen(true);
                }}
              >
                <span aria-hidden="true">⤓</span>
              </button>
            </div>,
            headerActions,
          )
        : null}
      <div className="workspace__main">
        <EditorToolbar
          canUndo={canUndo}
          canRedo={canRedo}
          shortcuts={shortcuts}
          executeAction={executeAction}
          onOpenHistory={() => setHistoryOpen(true)}
          onOpenAttachments={() => setAttachmentsOpen(true)}
          onAddTextAnnotation={addTextAnnotation}
          choreographyDiagram={choreographyDiagram}
          onOpenParticipants={() => setParticipantsOpen(true)}
          onOpenCustomTypes={() => setCustomTypesOpen(true)}
          minimapOpen={minimapOpen}
          onOpenTheme={() => setThemeOpen(true)}
          presenceOthers={presenceOthers}
          validationState={validationState}
          validationStatusLabel={validationStatusLabel}
          validationSummaryTitle={validationSummaryTitle}
          validationCount={validationCount}
          simulationOpen={simulationOpen}
          onToggleSimulation={() => {
            setSimulationOpen((value) => !value);
            if (!simulation) {
              void runSimulation();
            }
          }}
          warningsOpen={warningsOpen}
          onToggleWarnings={() => setWarningsOpen((value) => !value)}
          problemsOpen={problemsOpen}
          onToggleProblems={() => setProblemsOpen((value) => !value)}
          autoLayout={autoLayout}
          onAutoLayoutChange={(next) => {
            if (next) {
              clearAllPanelLayouts(diagramId);
            }
            setAutoLayout(next);
          }}
          commentsOpen={commentsOpen}
          onToggleComments={() => setCommentsOpen((value) => !value)}
          openComments={openCommentCount(markerComments)}
          inspectorOpen={inspectorOpen}
          onToggleInspector={() => setInspectorOpen((value) => !value)}
        />

        <EditorFormatToolbar selectedInspector={selectedInspector} applyPatch={applyPatch} />

        {draftWarning ? (
          <p className="canvas__overlay--error" role="status">
            {draftWarning}
          </p>
        ) : null}
        {draft ? (
          <div className="draft-banner" role="status">
            <span>
              {t('Найден локальный черновик от')}{' '}
              {new Date(draft.savedAt).toLocaleTimeString('ru-RU', {
                hour: '2-digit',
                minute: '2-digit',
              })}
              .
            </span>
            <button type="button" className="ghost-button" onClick={() => void restoreDraft()}>
              {t('Восстановить')}{' '}
            </button>
            <button type="button" className="ghost-button" onClick={discardDraft}>
              {t('Отбросить')}{' '}
            </button>
          </div>
        ) : null}

        <div className="editor-canvas-row" data-palette-theme={themeId}>
          <aside
            className="editor-palette-rail"
            ref={paletteRailRef}
            aria-label={t('Палитра элементов')}
          />
          <div className="canvas" ref={canvasRef}>
            <div
              ref={hostRef}
              className="canvas__host"
              data-testid="diagram-editor"
              data-ready={ready}
              data-canvas={canvasTheme}
              data-palette-theme={themeId}
              data-revision={revision}
              data-viewbox={`${viewbox.x} ${viewbox.y} ${viewbox.width} ${viewbox.height} ${viewbox.scale}`}
              onContextMenu={openContextMenu}
            />
            {!inspectorOpen ? (
              <button
                type="button"
                className="inspector-tab"
                title={t('Открыть свойства')}
                aria-label={t('Открыть свойства')}
                onClick={() => setInspectorOpen(true)}
              >
                {t('Свойства')}{' '}
              </button>
            ) : null}
            {presence.cursors.map((cursor) => {
              const point = overlayPointFromDiagram(cursor, viewbox);
              return (
                <div
                  key={cursor.connection_id}
                  className="presence-cursor"
                  style={{ left: point.x, top: point.y, color: cursor.color }}
                  aria-hidden="true"
                >
                  <span className="presence-cursor__dot" />
                  <span className="presence-cursor__name" style={{ background: cursor.color }}>
                    {cursor.name}
                  </span>
                </div>
              );
            })}
            {simulationOpen && simulation ? (
              <SimulationTokens
                steps={simulation.steps}
                index={simulationIndex}
                speed={simulationSpeed}
                nodes={simulationPoints.nodes}
                flows={simulationPoints.flows}
                runId={simulationRunId}
              />
            ) : null}
            <StageBands
              stages={stages}
              pools={stagePools}
              viewbox={viewbox}
              onToggle={toggleStage}
              onAdd={(stage) => addStageToPool(stage.poolId)}
              onRename={renameStage}
              onDelete={deleteStage}
              onDocumentation={setDocsStage}
              onResizePreview={previewStageResize}
              onResizeCommit={commitStageResize}
              onResizeCancel={cancelStageResize}
            />
            <LaneRoleStrip
              lanes={laneRoles}
              viewbox={viewbox}
              selectedId={selected?.type === 'bpmn:Lane' ? selected.id : null}
              onSelect={(laneId) => {
                const active = modelerRef.current;
                const lane = active?.get<ElementRegistryLike>('elementRegistry').get(laneId);
                if (active && lane) {
                  active.get<SelectionLike>('selection').select([lane]);
                }
              }}
              onRename={(laneId) => {
                const active = modelerRef.current;
                const lane = active?.get<ElementRegistryLike>('elementRegistry').get(laneId);
                if (active && lane) {
                  active.get<SelectionLike>('selection').select([lane]);
                  active.get<DirectEditingLike>('directEditing', false)?.activate(lane);
                }
              }}
            />
            {laneDropPreview ? (
              <div
                className="lane-drop-preview"
                data-testid="lane-drop-preview"
                aria-hidden="true"
                style={{
                  left: (laneDropPreview.x - viewbox.x) * viewbox.scale,
                  top: (laneDropPreview.y - viewbox.y) * viewbox.scale,
                  width: laneDropPreview.width * viewbox.scale,
                  height: laneDropPreview.height * viewbox.scale,
                }}
              >
                <span className="lane-drop-preview__label">{t('Переместить сюда')}</span>
              </div>
            ) : null}
            {marquee ? (
              <div
                className="canvas-marquee"
                style={{
                  left: marquee.left,
                  top: marquee.top,
                  width: marquee.width,
                  height: marquee.height,
                }}
                aria-hidden="true"
              />
            ) : null}
            {loadError ? (
              <p className="canvas__overlay canvas__overlay--error">{loadError}</p>
            ) : null}
            {!ready && !loadError ? (
              <p className="canvas__overlay">{t('открываю диаграмму…')}</p>
            ) : null}
            <div className="canvas-panels">
              {problemsOpen ? (
                <ProblemsPanel
                  report={validation}
                  stale={save.kind !== 'saved'}
                  busy={validationBusy}
                  error={validationError}
                  onSelect={openFinding}
                  onDownload={() => void downloadReport()}
                  downloading={reportDownloading}
                  onCheck={onCheck}
                  onClose={() => setProblemsOpen(false)}
                  highlighted={highlightedFinding}
                  scope={diagramId}
                  autoLayout={autoLayout}
                />
              ) : null}
              {simulationOpen ? (
                <SimulationPanel
                  report={simulation}
                  index={simulationIndex}
                  playing={simulationPlaying}
                  speed={simulationSpeed}
                  busy={simulationBusy}
                  error={simulationError}
                  onOpenError={openErrorElement}
                  variablesText={simulationVariablesText}
                  variablesError={simulationVariables.error}
                  onVariablesChange={setSimulationVariablesText}
                  eventsText={simulationEventsText}
                  eventsError={simulationEvents.error}
                  onEventsChange={setSimulationEventsText}
                  heatmap={simulationHeatmap}
                  onHeatmapChange={setSimulationHeatmap}
                  manual={simulationManual}
                  onManualChange={setSimulationManual}
                  onRun={() => void runSimulation({}, simulationVariables.variables)}
                  onChooseBranch={chooseSimulationBranch}
                  onStep={(next) => {
                    if (!simulation) {
                      return;
                    }
                    setSimulationPlaying(false);
                    setSimulationIndex(Math.max(0, Math.min(next, simulation.steps.length - 1)));
                  }}
                  onTogglePlay={() => setSimulationPlaying((value) => !value)}
                  onSpeedChange={setSimulationSpeed}
                  onClose={() => {
                    setSimulationOpen(false);
                    setSimulationPlaying(false);
                  }}
                  scope={diagramId}
                  autoLayout={autoLayout}
                  variables={simulationVariables.variables}
                  choices={simulationChoices}
                  events={simulationEvents.events}
                  branchIndex={simulationBranchIndex}
                />
              ) : null}
              {commentsOpen ? (
                <CommentsPanel
                  key={selected?.id ?? 'none'}
                  elementName={selected ? selected.businessObject.name || selected.id : null}
                  comments={comments}
                  currentUserId={currentUserId}
                  diagramOwnerId={ownerId}
                  isAdmin={isAdmin}
                  busy={commentsBusy}
                  error={commentsError}
                  total={commentsTotal}
                  hasMore={comments.length < commentsTotal}
                  loadingMore={commentsLoadingMore}
                  status={commentsStatus}
                  onlyMine={commentsOnlyMine}
                  onStatusChange={setCommentsStatus}
                  onOnlyMineChange={setCommentsOnlyMine}
                  onLoadMore={() => void loadMoreComments()}
                  subscribed={commentSubscription}
                  onToggleSubscription={() => void toggleCommentSubscription()}
                  onCreate={(body) => void addComment(body)}
                  onToggleResolved={(comment) => void toggleCommentResolved(comment)}
                  onDelete={(comment) => void removeComment(comment)}
                  onClose={() => setCommentsOpen(false)}
                  scope={diagramId}
                  autoLayout={autoLayout}
                />
              ) : null}
            </div>
          </div>
        </div>
      </div>

      <PropertiesPanel
        key={selected?.id ?? 'empty'}
        element={selectedInspector}
        onClose={() => setInspectorOpen(false)}
        inspectorOpen={inspectorOpen}
        markdownToolbar={markdownToolbar}
        onChange={applyPatch}
        hasDefaultStyle={
          selected ? Boolean(getDefaultStyle(styleDefaults, selected.businessObject.$type)) : false
        }
        onSaveDefaultStyle={saveDefaultStyleForSelected}
        onClearDefaultStyle={clearDefaultStyleForSelected}
        onEnterSubProcess={() => {
          if (selected) {
            enterSubProcess(selected);
          }
        }}
        stageCount={selectedPoolStages.length}
        onToggleStages={(enabled) => {
          if (selected) {
            togglePoolStages(selected.id, enabled);
          }
        }}
      />

      <ConnectionAnchors
        open={anchorEditor !== null}
        sourceName={
          anchorEditor?.connection.source?.businessObject.name ||
          anchorEditor?.connection.source?.id ||
          ''
        }
        targetName={
          anchorEditor?.connection.target?.businessObject.name ||
          anchorEditor?.connection.target?.id ||
          ''
        }
        source={anchorEditor?.source ?? 'right'}
        target={anchorEditor?.target ?? 'left'}
        onApply={(source, target) => {
          if (!anchorEditor) {
            return;
          }
          const modeler = modelerRef.current;
          const connection = anchorEditor.connection;
          if (!modeler || !connection.source || !connection.target) {
            return;
          }
          const sourceBounds = shapeBounds(connection.source);
          const targetBounds = shapeBounds(connection.target);
          if (!sourceBounds || !targetBounds) {
            return;
          }
          const modeling = modeler.get<ModelingLike>('modeling');
          // Считаем маршрут layouter'ом с новыми концами — старые изломы
          // могут пересекать фигуры после переноса точки примыкания.
          // У `modeling.layoutConnection` нет возврата: это команда.
          const waypoints = modeler.get<LayouterLike>('layouter').layoutConnection(connection, {
            connectionStart: anchorPoint(sourceBounds, source),
            connectionEnd: anchorPoint(targetBounds, target),
          });
          modeling.updateWaypoints(connection, waypoints);
          setAnchorEditor(null);
        }}
        onClose={() => setAnchorEditor(null)}
      />
      <ContextMenu
        menu={menu}
        onClose={() => {
          setMenu(null);
          setReplaceMenu(null);
          setReplaceInline(false);
        }}
        aside={
          replaceInline && replaceMenu ? (
            <ReplaceMenu
              menu={replaceMenu}
              inline
              onClose={() => {
                setReplaceMenu(null);
                setReplaceInline(false);
                setMenu(null);
              }}
            />
          ) : undefined
        }
      />
      {!replaceInline ? (
        <ReplaceMenu
          menu={replaceMenu}
          onClose={() => {
            setReplaceMenu(null);
            setReplaceInline(false);
          }}
        />
      ) : null}
      <VersionHistoryDialog
        open={historyOpen}
        diagramId={diagramId}
        onClose={() => setHistoryOpen(false)}
        onRestored={() => window.location.reload()}
      />
      <AttachmentsDialog
        open={attachmentsOpen}
        diagramId={diagramId}
        elementId={selected?.id ?? null}
        elementName={selected?.businessObject.name || selected?.id || null}
        onClose={() => setAttachmentsOpen(false)}
      />
      <ExportDialog
        open={exportOpen}
        diagramId={diagramId}
        busy={exportBusy}
        progress={exportProgress}
        error={exportError}
        job={exportJob}
        onClose={closeExport}
        onExport={(kind, options) => void runExport(kind, options)}
        onDownloadJob={(item) => void downloadHistoryJob(item)}
      />
      <ThemeSettings
        open={themeOpen}
        value={themeId}
        canvas={canvasTheme}
        onChange={updateTheme}
        onCanvasChange={updateCanvasTheme}
        onClose={() => setThemeOpen(false)}
      />
      <StageDocumentationDialog
        stage={docsStage}
        onSave={(stage, description) => {
          const value = description.trim();
          updateStages(
            stages.map((item) =>
              item.id === stage.id ? { ...item, description: value || undefined } : item,
            ),
          );
        }}
        onClose={() => setDocsStage(null)}
      />
      <ChoreographyParticipantNameDialog
        participant={participantEditor}
        onSave={renameChoreographyParticipant}
        onClose={() => setParticipantEditor(null)}
      />
      <ChoreographyParticipantsDialog
        open={participantsOpen}
        participants={choreographyParticipantsDoc}
        onSave={saveChoreographyParticipants}
        onClose={() => setParticipantsOpen(false)}
      />
      <CustomTypesDialog
        open={customTypesOpen}
        types={customTypes}
        onSave={saveCustomTypeSet}
        onClose={() => setCustomTypesOpen(false)}
      />
      <SettingsDialog
        open={settingsOpen}
        meta={metaDraft}
        metaSaving={metaSaving}
        metaError={metaError}
        onMetaChange={onMetaChange}
        onMetaSave={onMetaSave}
        autosaveSeconds={autosaveSeconds}
        onAutosaveChange={(seconds) => {
          setAutosaveSeconds(seconds);
          writePreference('autosaveSeconds', seconds, loadAutosaveSeconds());
        }}
        validationMode={validationMode}
        onValidationModeChange={(mode) => {
          setValidationMode(mode);
          writePreference('validationMode', mode, loadValidationMode());
        }}
        markdownToolbar={markdownToolbar}
        onMarkdownToolbarChange={(enabled) => {
          setMarkdownToolbar(enabled);
          writePreference('markdownToolbar', enabled, loadMarkdownToolbarEnabled());
        }}
        mouseMode={mouseMode}
        onMouseModeChange={(mode) => {
          setMouseMode(mode);
          writePreference('mouseMode', mode, loadCanvasMouseMode());
        }}
        typePalette={typePaletteEnabled}
        onTypePaletteChange={(enabled) => {
          setTypePaletteEnabled(enabled);
          writePreference('typePalette', enabled, loadTypePaletteEnabled());
          if (!enabled) {
            setReplaceMenu(null);
          }
        }}
        resizeTasks={resizeSettings.tasks}
        resizeOthers={resizeSettings.others}
        compactBoundaryEvents={resizeSettings.compactBoundaryEvents}
        onResizeChange={updateResizeSettings}
        defaultTheme={defaultTheme}
        onDefaultThemeChange={updateDefaultTheme}
        onSavePortalDefaults={() => {
          savePortalDefaults({
            theme: themeId,
            canvas: canvasTheme,
            resizeTasks: resizeSettings.tasks,
            resizeOthers: resizeSettings.others,
            compactBoundaryEvents: resizeSettings.compactBoundaryEvents,
          });
          notify('success', t('Значения сохранены для новых схем'));
        }}
        hasOverrides={Object.keys(preferences).length > 0}
        onResetOverrides={resetPreferences}
        onClose={onSettingsClose}
      />
    </div>
  );
}
