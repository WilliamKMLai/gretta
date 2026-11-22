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
import { DEFAULT_SETTINGS, useSettingsStore } from '../settings.store';
import type { UseSettingsFormResult } from '../useSettingsForm';

const useStyles = makeStyles({
  section: { display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalM },
});

export function KnowledgeBaseSection({
  form,
  commit,
  setAndCommit,
}: UseSettingsFormResult): ReactElement {
  const styles = useStyles();
  const queryClient = useQueryClient();
  const {
    formState: { errors },
    setValue,
    watch,
  } = form;
  const models = useModels();
  const installed = models.data ?? [];
  const embeddingModel = watch('defaultEmbeddingModel');
  const kbEnabled = watch('kbEnabled');
  // Literature ranking (ADR-029) uses this same model, so someone who only
  // wants literature search — knowledge base left off — still needs to see
  // and fix it. Gating on `kbEnabled` alone left them with no picker, no
  // "not installed" warning, and only an opaque runtime error at search time.
  const litEnabled = watch('litEnabled');
  const showEmbeddingModel = kbEnabled || litEnabled;
  const targetEmbeddingModel =
    embeddingModel !== '' ? embeddingModel : DEFAULT_SETTINGS.defaultEmbeddingModel;
  const missingEmbedSelection =
    embeddingModel !== '' && !models.isLoading && !isModelInstalled(installed, embeddingModel);
  const pullEmbeddingModel = useModelPull(targetEmbeddingModel, {
    onSuccess: (pulled) => {
      setAndCommit('defaultEmbeddingModel', pulled);
    },
  });

  const commitKbUrl = (): void => {
    const previous = useSettingsStore.getState().kbUrl;
    commit('kbUrl');
    if (useSettingsStore.getState().kbUrl !== previous) {
      void queryClient.invalidateQueries({ queryKey: kbKeys.health });
      void queryClient.invalidateQueries({ queryKey: kbKeys.collections });
    }
  };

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
            setAndCommit('kbEnabled', data.checked);
          }}
        />
      </Field>

      {!kbEnabled ? null : (
        <Field
          label="Companion URL"
          required
          validationMessage={errors.kbUrl?.message ?? null}
          hint="Default https://localhost:11436 (`pnpm kb`). Use http://localhost:11436 when running with GRETTA_KB_INSECURE=1."
        >
          <Input
            value={watch('kbUrl')}
            onChange={(_, data) => {
              setValue('kbUrl', data.value, { shouldValidate: true });
            }}
            onBlur={commitKbUrl}
            onKeyDown={(event) => {
              if (event.key === 'Enter') commitKbUrl();
            }}
          />
        </Field>
      )}

      {/*
       * The knowledge-base-specific controls below this point still hide
       * until that feature is on — a settings panel that shows every control
       * at once is how this one got long enough to need reorganising in the
       * first place. The embedding model is the one exception: it's shown
       * whenever knowledge base OR literature search is on, since both
       * depend on it.
       */}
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
              setAndCommit('defaultEmbeddingModel', data.value);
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
        <ModelPullControl
          modelName={targetEmbeddingModel}
          isPulling={pullEmbeddingModel.isPulling}
          status={pullEmbeddingModel.status}
          completed={pullEmbeddingModel.completed}
          total={pullEmbeddingModel.total}
          fraction={pullEmbeddingModel.fraction}
          error={pullEmbeddingModel.error}
          onStart={pullEmbeddingModel.startPull}
          onCancel={pullEmbeddingModel.cancelPull}
        />
      ) : null}
    </div>
  );
}
