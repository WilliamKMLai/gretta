/**
 * Settings panel (ARCHITECTURE.md §10; ROADMAP Phase 9).
 *
 * Immediate controls read and write `useSettingsStore` directly; free-text
 * inputs buffer locally until blur or Enter via `useBufferedInput`. See
 * ADR-016 for why settings hot-apply without a Save button.
 */
import type { ReactElement } from 'react';
import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  Button,
  Divider,
  Field,
  Radio,
  RadioGroup,
  Subtitle2,
  Switch,
  Text,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import { ArrowResetRegular } from '@fluentui/react-icons';
import { Kbd } from '../../../components/Kbd';
import { useAppToasts } from '../../../components/toaster';
import type { HostInfo } from '../../../services/office';
import type { AppSettings } from '../../../types/domain';
import { useSettingsStore } from '../settings.store';
import { ConnectionSection } from './ConnectionSection';
import { GenerationSection } from './GenerationSection';
import { KnowledgeBaseSection } from './KnowledgeBaseSection';
import { LiteratureSection } from './LiteratureSection';

const useStyles = makeStyles({
  group: { display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalM },
  heading: { margin: 0 },
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalM,
    paddingBottom: tokens.spacingVerticalL,
  },
  shortcuts: {
    display: 'grid',
    gridTemplateColumns: 'auto 1fr',
    columnGap: tokens.spacingHorizontalM,
    rowGap: tokens.spacingVerticalXS,
    alignItems: 'center',
  },
});

export interface SettingsPanelProps {
  platform: HostInfo['platform'];
}

export function SettingsPanel({ platform }: SettingsPanelProps): ReactElement {
  const styles = useStyles();
  const toasts = useAppToasts();
  const streaming = useSettingsStore((state) => state.streaming);
  const autoCopy = useSettingsStore((state) => state.autoCopy);
  const autoInsert = useSettingsStore((state) => state.autoInsert);
  const theme = useSettingsStore((state) => state.theme);
  const setSettings = useSettingsStore((state) => state.setSettings);
  const resetSettings = useSettingsStore((state) => state.resetSettings);

  return (
    <div className={styles.root}>
      <ConnectionSection platform={platform} />

      <Divider />

      <Accordion collapsible>
        <AccordionItem value="generation">
          <AccordionHeader as="h3" size="large">
            Generation
          </AccordionHeader>
          <AccordionPanel>
            <div className={styles.group}>
              <GenerationSection />
            </div>
          </AccordionPanel>
        </AccordionItem>
      </Accordion>

      <Divider />

      <div className={styles.group}>
        <Subtitle2 as="h3" className={styles.heading}>
          Response handling
        </Subtitle2>
        <Switch
          label="Stream tokens live"
          checked={streaming}
          onChange={(_, data) => {
            setSettings({ streaming: data.checked });
          }}
        />
        <Switch
          label="Copy result to clipboard automatically"
          checked={autoCopy}
          onChange={(_, data) => {
            setSettings({ autoCopy: data.checked });
          }}
        />
        <Switch
          label="Insert result at cursor automatically"
          checked={autoInsert}
          onChange={(_, data) => {
            setSettings({ autoInsert: data.checked });
          }}
        />
      </div>

      <Divider />

      <KnowledgeBaseSection />

      <Divider />

      <LiteratureSection />

      <Divider />

      <div className={styles.group}>
        <Subtitle2 as="h3" className={styles.heading}>
          Appearance
        </Subtitle2>
        <Field label="Theme">
          <RadioGroup
            value={theme}
            onChange={(_, data) => {
              setSettings({ theme: data.value as AppSettings['theme'] });
            }}
          >
            <Radio value="light" label="Light" />
            <Radio value="dark" label="Dark" />
            <Radio value="system" label="Match system" />
            <Radio value="office" label="Match Word" />
          </RadioGroup>
        </Field>
      </div>

      <Divider />
      <Subtitle2 as="h3" className={styles.heading}>
        Keyboard shortcuts
      </Subtitle2>
      <div className={styles.shortcuts}>
        <span>
          <Kbd>⌘/Ctrl</Kbd> + <Kbd>Enter</Kbd>
        </span>
        <Text size={200}>Generate</Text>
        <span>
          <Kbd>Esc</Kbd>
        </span>
        <Text size={200}>Stop generating</Text>
        <span>
          <Kbd>⌘/Ctrl</Kbd> + <Kbd>Shift</Kbd> + <Kbd>C</Kbd>
        </span>
        <Text size={200}>Copy result</Text>
        <span>
          <Kbd>⌘/Ctrl</Kbd> + <Kbd>Shift</Kbd> + <Kbd>I</Kbd>
        </span>
        <Text size={200}>Insert result at cursor</Text>
      </div>

      <Divider />
      <Button
        appearance="secondary"
        icon={<ArrowResetRegular />}
        onClick={() => {
          resetSettings();
          toasts.success('Settings reset to defaults');
        }}
      >
        Reset to defaults
      </Button>
    </div>
  );
}
