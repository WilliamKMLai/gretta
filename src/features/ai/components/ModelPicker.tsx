/**
 * Header model selector (ARCHITECTURE.md §10). Reads the installed models
 * from the server cache and binds the choice to settings.defaultModel — one
 * persisted source of truth for "the current model". Loading, error, and
 * empty states are explicit (Phase 6 exit item).
 */
import { useEffect, useMemo } from 'react';
import type { ReactElement } from 'react';
import { Dropdown, Option, Spinner, Text, makeStyles, tokens } from '@fluentui/react-components';
import { ModelPullControl } from '../../../components/ModelPullControl';
import { useModelPull } from '../../../hooks/useModelPull';
import { useModels } from '../../../hooks/useOllamaQueries';
import { useSettingsStore } from '../../settings';

const RECOMMENDED_CHAT_MODEL = 'llama3.1:8b';
const RECOMMENDED_CHAT_MODEL_SIZE = '~4.7 GB';

/**
 * Embedding-only model substrings (matching features/knowledgebase/embeddingModels.ts;
 * kept local so features/ai stays decoupled from features/knowledgebase internals).
 */
const EMBEDDING_HINTS = [
  'embed',
  'bge',
  'gte-',
  'e5-',
  'minilm',
  'nomic',
  'mxbai',
  'snowflake-arctic',
] as const;

function looksLikeEmbeddingModel(name: string): boolean {
  const lower = name.toLowerCase();
  return EMBEDDING_HINTS.some((hint) => lower.includes(hint));
}

const useStyles = makeStyles({
  root: { display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalXXS, minWidth: 0 },
  dropdown: { minWidth: 0 },
  error: { color: tokens.colorPaletteRedForeground1 },
});

export function ModelPicker(): ReactElement {
  const styles = useStyles();
  const models = useModels();
  const selected = useSettingsStore((state) => state.defaultModel);
  const setSettings = useSettingsStore((state) => state.setSettings);
  const pull = useModelPull(RECOMMENDED_CHAT_MODEL, {
    onSuccess: (pulled) => {
      setSettings({ defaultModel: pulled });
    },
  });

  const chatModels = useMemo(
    () =>
      (models.data ?? []).filter(
        (model) => !looksLikeEmbeddingModel(model.name) || model.name === selected,
      ),
    [models.data, selected],
  );

  const firstChatModel = useMemo(
    () => (models.data ?? []).find((model) => !looksLikeEmbeddingModel(model.name)),
    [models.data],
  );

  useEffect(() => {
    if (selected !== null) return;
    if (firstChatModel !== undefined) {
      setSettings({ defaultModel: firstChatModel.name });
    }
  }, [selected, firstChatModel, setSettings]);

  const placeholder = models.isPending
    ? 'Loading models…'
    : models.isError
      ? 'Ollama unreachable'
      : chatModels.length === 0
        ? 'No models installed'
        : 'Select a model';

  return (
    <div className={styles.root}>
      <Dropdown
        className={styles.dropdown}
        aria-label="Model"
        placeholder={placeholder}
        disabled={models.isPending || models.isError || chatModels.length === 0}
        value={selected ?? ''}
        selectedOptions={selected === null ? [] : [selected]}
        onOptionSelect={(_, data) => {
          if (typeof data.optionValue === 'string') {
            setSettings({ defaultModel: data.optionValue });
          }
        }}
        {...(models.isPending ? { expandIcon: <Spinner size="extra-tiny" /> } : {})}
      >
        {chatModels.map((model) => (
          <Option key={model.name} value={model.name} text={model.name}>
            {model.name}
            {model.parameterSize === null ? '' : ` · ${model.parameterSize}`}
          </Option>
        ))}
      </Dropdown>
      {models.isError ? (
        <Text size={200} className={styles.error}>
          Can't load models — check the connection banner.
        </Text>
      ) : models.isSuccess && chatModels.length === 0 ? (
        <ModelPullControl
          modelName={RECOMMENDED_CHAT_MODEL}
          sizeHint={RECOMMENDED_CHAT_MODEL_SIZE}
          isPulling={pull.isPulling}
          status={pull.status}
          completed={pull.completed}
          total={pull.total}
          fraction={pull.fraction}
          error={pull.error}
          onStart={pull.startPull}
          onCancel={pull.cancelPull}
        />
      ) : null}
    </div>
  );
}
