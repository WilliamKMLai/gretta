/**
 * Knowledge base settings.
 *
 * Split out of ConnectionSection as part of grouping settings by feature. The
 * embedding model lives here rather than with the other model pickers because
 * this is where people look for it — it was originally filed under Connection,
 * as a property of the server, which is technically true and practically
 * useless when someone is trying to get their documents indexed.
 *
 * It does serve literature ranking as well, and the hint says so, so a user
 * changing it here is not surprised later.
 */
import type { ReactElement } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  Field,
  Input,
  Select,
  Subtitle2,
  Switch,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import { ModelPullControl } from '../../../components/ModelPullControl';
import { kbKeys } from '../../../hooks/useKbQueries';
import { isModelInstalled, useModelPull } from '../../../hooks/useModelPull';
import { useModels } from '../../../hooks/useOllamaQueries';
import { urlFieldSchema } from '../settings.schema';
import { DEFAULT_SETTINGS, useSettingsStore } from '../settings.store';
import { useBufferedInput } from '../useBufferedInput';

const useStyles = makeStyles({
  section: { display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalM },
});

export function KnowledgeBaseSection(): ReactElement {
  const styles = useStyles();
  const queryClient = useQueryClient();
  const models = useModels();
  const installed = models.data ?? [];

  const embeddingModel = useSettingsStore((state) => state.defaultEmbeddingModel);
  const kbEnabled = useSettingsStore((state) => state.kbEnabled);
  const kbUrl = useSettingsStore((state) => state.kbUrl);
  // Literature ranking (ADR-029) uses this same model, so someone who only
  // wants literature search — knowledge base left off — still needs to see
  // and fix it.
  const litEnabled = useSettingsStore((state) => state.litEnabled);
  const setSettings = useSettingsStore((state) => state.setSettings);

  const kbUrlInput = useBufferedInput({
    storeValue: kbUrl,
    schema: urlFieldSchema,
    onCommit: (nextKbUrl) => {
      const previous = useSettingsStore.getState().kbUrl;
      setSettings({ kbUrl: nextKbUrl });
      if (nextKbUrl !== previous) {
        void queryClient.invalidateQueries({ queryKey: kbKeys.health });
        void queryClient.invalidateQueries({ queryKey: kbKeys.collections });
      }
    },
  });

  const showEmbeddingModel = kbEnabled || litEnabled;
  const targetEmbeddingModel =
    embeddingModel !== '' ? embeddingModel : DEFAULT_SETTINGS.defaultEmbeddingModel;
  const missingEmbedSelection =
    embeddingModel !== '' && !models.isLoading && !isModelInstalled(installed, embeddingModel);
  const pullEmbeddingModel = useModelPull(targetEmbeddingModel, {
    onSuccess: (pulled) => {
      setSettings({ defaultEmbeddingModel: pulled });
    },
  });

  return (
    <div className={styles.section}>
      <Subtitle2 as="h3">Knowledge base</Subtitle2>
      <Field
        label="Knowledge base"
        hint="Lets GRETTA draw on your own documents. Off by default; needs the local companion running (`pnpm kb`)."
      >
        <Switch
          checked={kbEnabled}
          label={kbEnabled ? 'On' : 'Off'}
          onChange={(_, data) => {
            setSettings({ kbEnabled: data.checked });
          }}
        />
      </Field>

      {!kbEnabled ? null : (
        <Field
          label="Companion URL"
          required
          validationMessage={kbUrlInput.error}
          hint="Default https://localhost:11436 (`pnpm kb`). Use http://localhost:11436 when running with GRETTA_KB_INSECURE=1."
        >
          <Input
            value={kbUrlInput.value}
            onChange={kbUrlInput.onChange}
            onBlur={kbUrlInput.onBlur}
            onKeyDown={kbUrlInput.onKeyDown}
          />
        </Field>
      )}

      {!showEmbeddingModel ? null : (
        <Field
          label="Embedding model"
          hint={
            missingEmbedSelection
              ? `${embeddingModel} is not installed on this server — pull it or pick another.`
              : 'Used by the knowledge base and by literature ranking. Must be an embedding model (e.g. nomic-embed-text, mxbai-embed-large), not a chat model. Changing it here does not touch existing collections.'
          }
        >
          <Select
            value={embeddingModel}
            disabled={models.isLoading}
            onChange={(_, data) => {
              setSettings({ defaultEmbeddingModel: data.value });
            }}
          >
            {missingEmbedSelection && (
              <option value={embeddingModel}>{embeddingModel} (not installed)</option>
            )}
            {installed.map((model) => (
              <option key={model.name} value={model.name}>
                {model.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {showEmbeddingModel &&
      models.isSuccess &&
      !isModelInstalled(installed, targetEmbeddingModel) ? (
        <ModelPullControl modelName={targetEmbeddingModel} pull={pullEmbeddingModel} />
      ) : null}
    </div>
  );
}
