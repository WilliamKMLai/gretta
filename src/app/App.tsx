/**
 * Application shell (ARCHITECTURE.md §10): brand row with History/Settings
 * toggles, a picker row while chatting, and the active view. The scroll
 * contract from Phase 4's shell fix carries over — html/body/#root are
 * height:100%/overflow:hidden (global.css), <main> passes minHeight:0 down,
 * and each view owns its scroll region. The FluentProvider itself is
 * deliberately style-free (ADR-014): Fluent copies the provider's className
 * onto portal mount wrappers, so all visual styling lives on the inner
 * #gretta-app root div, sized 100vh because the provider is auto-height.
 */
import type { ReactElement } from 'react';
import {
  Button,
  FluentProvider,
  ToggleButton,
  Toolbar,
  Tooltip,
  mergeClasses,
  Toaster,
  makeStyles,
  teamsHighContrastTheme,
  tokens,
  webDarkTheme,
} from '@fluentui/react-components';
import {
  AddRegular,
  HistoryRegular,
  BookSearchRegular,
  LibraryRegular,
  SettingsRegular,
} from '@fluentui/react-icons';
import { QueryClientProvider } from '@tanstack/react-query';
import { APP_TOASTER_ID } from '../components/toaster';
import {
  ModelPicker,
  abortActiveGeneration,
  useAttachmentsStore,
  useStreamStore,
} from '../features/ai';
import { useHistoryStore } from '../features/history';
import { KnowledgeBasePanel, useDocumentBinding } from '../features/knowledgebase';
import { LiteraturePanel } from '../features/literature';
import { PromptPicker } from '../features/prompts';
import { useTheme } from '../features/settings';
import type { HostInfo } from '../services/office';
import { APP_SHELL_ID } from './bootDiagnostics';
import { queryClient } from './queryClient';
import { useUiStore } from './ui.store';
import type { AppView } from './ui.store';
import { ChatView } from './views/ChatView';
import { HistoryView } from './views/HistoryView';
import { SettingsView } from './views/SettingsView';

const useStyles = makeStyles({
  root: {
    // 100vh, not 100%: the FluentProvider above is intentionally unstyled and
    // auto-height (ADR-014 — portal wrappers inherit the provider className).
    height: '100vh',
    display: 'flex',
    flexDirection: 'column',
    backgroundColor: tokens.colorNeutralBackground2,
  },
  header: {
    display: 'flex',
    flexDirection: 'column',
    flexShrink: 0,
    backgroundColor: tokens.colorNeutralBackground1,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  brandRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spacingHorizontalS,
    padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalM}`,
  },
  headerPersonalityClearance: {
    // Office's personality menu (the ⓘ) overlays the TOP-RIGHT of the pane's
    // web content on Mac and Office on the web (documented platform behavior);
    // reserve clearance so our rightmost control stays visible and clickable.
    paddingRight: '30px',
  },
  brand: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spacingHorizontalXS,
  },
  /**
   * The knowledge-graph mark, at the size the ribbon uses. Rendered from the
   * same asset as the Office icons so the pane and the ribbon never drift.
   */
  brandMark: {
    width: '22px',
    height: '22px',
    display: 'block',
    flexShrink: 0,
  },
  /**
   * Wordmark. Letter-spacing and weight carry the styling rather than a colour,
   * so it stays legible across the light, dark, and Match-Word themes.
   */
  brandWord: {
    fontSize: tokens.fontSizeBase400,
    fontWeight: tokens.fontWeightBold,
    letterSpacing: '0.1em',
    lineHeight: 1.2,
    color: tokens.colorNeutralForeground1,
    userSelect: 'none',
    '@media (max-width: 300px)': {
      display: 'none',
    },
  },
  navToolbar: { padding: 0, gap: tokens.spacingHorizontalXXS },
  activeNav: {
    '&[aria-pressed="true"]': {
      backgroundColor: tokens.colorBrandBackground2,
      color: tokens.colorBrandForeground2,
    },
    '&[aria-pressed="true"]:hover': {
      backgroundColor: tokens.colorBrandBackground2Hover,
      color: tokens.colorBrandForeground2Hover,
    },
  },
  pickers: {
    display: 'grid',
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    gap: tokens.spacingHorizontalS,
    padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalM}`,
    backgroundColor: tokens.colorNeutralBackground2,
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    '@media (max-width: 270px)': {
      gridTemplateColumns: 'minmax(0, 1fr)',
    },
  },
  picker: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalXXS,
    minWidth: 0,
  },
  pickerLabel: {
    color: tokens.colorNeutralForeground2,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontWeight: tokens.fontWeightSemibold,
  },
  main: {
    flexGrow: 1,
    minHeight: 0, // load-bearing: hands scroll ownership to the views
    display: 'flex',
    flexDirection: 'column',
    padding: tokens.spacingHorizontalM,
  },
  kbView: {
    height: '100%',
    minHeight: 0,
    overflowY: 'auto',
  },
});

export interface AppProps {
  hostInfo: HostInfo;
}

export function App({ hostInfo }: AppProps): ReactElement {
  const styles = useStyles();
  const theme = useTheme();
  useDocumentBinding();
  const view = useUiStore((state) => state.view);
  const setView = useUiStore((state) => state.setView);

  const toggle = (target: AppView): void => {
    setView(view === target ? 'chat' : target);
  };

  const personalityMenuClearance =
    hostInfo.available && (hostInfo.platform === 'Mac' || hostInfo.platform === 'OfficeOnline');

  return (
    <FluentProvider theme={theme}>
      <QueryClientProvider client={queryClient}>
        <div
          id={APP_SHELL_ID}
          className={styles.root}
          style={{
            colorScheme:
              theme === webDarkTheme || theme === teamsHighContrastTheme ? 'dark' : 'light',
          }}
        >
          <Toaster toasterId={APP_TOASTER_ID} />
          <header className={styles.header}>
            <div
              className={mergeClasses(
                styles.brandRow,
                personalityMenuClearance && styles.headerPersonalityClearance,
              )}
            >
              <div className={styles.brand}>
                <img
                  src="assets/gretta-icon-64.png"
                  alt=""
                  aria-hidden="true"
                  className={styles.brandMark}
                />
                <span
                  className={styles.brandWord}
                  title="Generative Research Engine for Technical Text Authoring"
                >
                  GRETTA
                </span>
              </div>
              {/*
               * Starting fresh is a navigation action, not something buried in
               * whichever pane you happen to be in. It was tried inside the
               * saved-result banner and inside the history header; both put it
               * somewhere you had to already be, and the banner one overlapped
               * its own text.
               */}
              <Toolbar size="small" aria-label="Navigation" className={styles.navToolbar}>
                <Tooltip content="New prompt" relationship="label" withArrow>
                  <Button
                    appearance="subtle"
                    size="small"
                    icon={<AddRegular />}
                    aria-label="New prompt"
                    onClick={() => {
                      abortActiveGeneration();
                      useStreamStore.getState().reset();
                      useAttachmentsStore.getState().clear();
                      useHistoryStore.getState().setActiveRecord(null);
                      useUiStore.getState().setDraft('');
                      setView('chat');
                    }}
                  />
                </Tooltip>
                <Tooltip content="Past generations" relationship="label" withArrow>
                  <ToggleButton
                    className={styles.activeNav}
                    appearance="subtle"
                    size="small"
                    icon={<HistoryRegular />}
                    aria-label="History"
                    checked={view === 'history'}
                    onClick={() => {
                      toggle('history');
                    }}
                  />
                </Tooltip>
                <Tooltip content="Knowledge base" relationship="label" withArrow>
                  <ToggleButton
                    className={styles.activeNav}
                    appearance="subtle"
                    size="small"
                    icon={<LibraryRegular />}
                    aria-label="Knowledge base"
                    checked={view === 'knowledge-base'}
                    onClick={() => {
                      toggle('knowledge-base');
                    }}
                  />
                </Tooltip>
                <Tooltip content="Find literature" relationship="label" withArrow>
                  <ToggleButton
                    className={styles.activeNav}
                    appearance="subtle"
                    size="small"
                    icon={<BookSearchRegular />}
                    aria-label="Literature"
                    checked={view === 'literature'}
                    onClick={() => {
                      toggle('literature');
                    }}
                  />
                </Tooltip>
                <Tooltip content="Settings" relationship="label" withArrow>
                  <ToggleButton
                    className={styles.activeNav}
                    appearance="subtle"
                    size="small"
                    icon={<SettingsRegular />}
                    aria-label="Settings"
                    checked={view === 'settings'}
                    onClick={() => {
                      toggle('settings');
                    }}
                  />
                </Tooltip>
              </Toolbar>
            </div>
            {view === 'chat' ? (
              <div className={styles.pickers}>
                <div className={styles.picker}>
                  <span aria-hidden="true" className={styles.pickerLabel}>
                    Model
                  </span>
                  <ModelPicker />
                </div>
                <div className={styles.picker}>
                  <span aria-hidden="true" className={styles.pickerLabel}>
                    Prompt template
                  </span>
                  <PromptPicker />
                </div>
              </div>
            ) : null}
          </header>
          <main className={styles.main}>
            {view === 'chat' ? (
              <ChatView hostInfo={hostInfo} />
            ) : view === 'history' ? (
              <HistoryView />
            ) : view === 'literature' ? (
              <LiteraturePanel />
            ) : view === 'knowledge-base' ? (
              <div className={styles.kbView}>
                <KnowledgeBasePanel />
              </div>
            ) : (
              <SettingsView hostInfo={hostInfo} />
            )}
          </main>
        </div>
      </QueryClientProvider>
    </FluentProvider>
  );
}
