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
import {
  RECOMMENDED_CHAT_MODEL,
  RECOMMENDED_CHAT_MODEL_SIZE,
  looksLikeEmbeddingModel,
} from '../../../utils/models';
import { useSettingsStore } from '../../settings';

const useStyles = makeStyles({
  root: { display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalXXS, minWidth: 0 },
  currentValue: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
  },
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
  const currentValue = selected === null || selected === '' ? placeholder : selected;

  return (
    <div className={styles.root}>
      <Dropdown
        className={styles.dropdown}
        button={{
          children: (
            <span className={styles.currentValue} title={currentValue}>
              {currentValue}
            </span>
          ),
        }}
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
          pull={pull}
        />
      ) : null}
    </div>
  );
}
