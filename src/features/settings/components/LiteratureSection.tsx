/**
 * Literature settings (DECISIONS.md ADR-028).
 *
 * These toggles are the security control, not the CSP — the CSP is static and
 * cannot express a per-source switch, so it bounds the blast radius to a known
 * host list while these decide what is actually contacted. Everything ships
 * off.
 *
 * The privacy consequence is stated *here*, at the point of enabling, in the
 * same words as the README and the search surface. ADR-028 requires the same
 * wording in all three places, because a user must never meet a stronger
 * version of the promise than the one that holds. OpenAlex gets its own
 * sentence: it receives the identifiers of results being ranked, so it learns
 * what is being read rather than only what was searched for, and that is a
 * different disclosure.
 */
import type { ReactElement } from 'react';
import {
  Subtitle2,
  Caption1,
  Button,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  Select,
  Switch,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import { useAppToasts } from '../../../components/toaster';
import { useModels } from '../../../hooks/useOllamaQueries';
import { clearCache, useLiteratureStore } from '../../literature';
import { contactEmailFieldSchema, openAlexKeyFieldSchema } from '../settings.schema';
import { useSettingsStore } from '../settings.store';
import { useBufferedInput } from '../useBufferedInput';

const useStyles = makeStyles({
  section: { display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalM },
  sources: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalXS,
    paddingLeft: tokens.spacingHorizontalM,
  },
  note: { color: tokens.colorNeutralForeground3 },
});

interface SourceRow {
  key: 'pubmed' | 'biorxiv' | 'medrxiv' | 'openalex';
  label: string;
  hint: string;
}

/**
 * Every source here is implemented and reachable from the task pane. arXiv was
 * removed rather than shown disabled: it sends no CORS header, so a browser can
 * never read its response, and neither can DataCite, which is the only other
 * route to arXiv metadata. `pnpm smoke:lit` still measures both, so the
 * decision has standing evidence and would reverse itself if either changed.
 */
const SOURCES = [
  {
    key: 'pubmed',
    label: 'PubMed',
    hint: 'Primary source. Free, no account needed, and the best abstract coverage of any source. Strongest in biomedicine, weaker outside it.',
  },
  {
    key: 'biorxiv',
    label: 'bioRxiv',
    hint: 'Biology preprints. bioRxiv publishes no keyword search API, so these are found through Crossref, filtered to preprints from that server.',
  },
  {
    key: 'medrxiv',
    label: 'medRxiv',
    hint: 'Health sciences preprints, found the same way as bioRxiv.',
  },
  {
    key: 'openalex',
    label: 'OpenAlex',
    hint: 'Broad coverage, and the only source of venue standing and citation measures. Requires a free account and meters usage against a daily allowance, which is why it is not the primary source. It also receives the identifiers of results being ranked, so it learns what you are reading, not only what you searched for.',
  },
] as const satisfies readonly SourceRow[];

export function LiteratureSection(): ReactElement {
  const styles = useStyles();
  const enabled = useSettingsStore((state) => state.litEnabled);
  const sources = useSettingsStore((state) => state.litSources);
  const verification = useSettingsStore((state) => state.litVerification);
  const openAlexKey = useSettingsStore((state) => state.litOpenAlexKey);
  const contactEmail = useSettingsStore((state) => state.litContactEmail);
  const draftModel = useSettingsStore((state) => state.litDraftModel) ?? '';
  const setSettings = useSettingsStore((state) => state.setSettings);

  const openAlexKeyInput = useBufferedInput({
    storeValue: openAlexKey,
    schema: openAlexKeyFieldSchema,
    onCommit: (nextKey) => {
      setSettings({ litOpenAlexKey: nextKey });
    },
  });

  const contactEmailInput = useBufferedInput({
    storeValue: contactEmail,
    schema: contactEmailFieldSchema,
    onCommit: (nextEmail) => {
      setSettings({ litContactEmail: nextEmail });
    },
  });

  const models = useModels();
  const installed = (models.data ?? []).map((model) => model.name);
  const toasts = useAppToasts();

  const onClearCache = (): void => {
    void clearCache().then(() => {
      // The store isn't persisted, but leaving the last query and results on
      // screen after the user asked to clear their search history would say
      // one thing and do another.
      useLiteratureStore.getState().reset();
      toasts.success('Literature cache and search history cleared.');
    });
  };

  return (
    <div className={styles.section}>
      <Subtitle2 as="h3">Literature search</Subtitle2>
      <Field
        label="Literature search"
        hint="Off by default. Nothing reaches the internet until you turn on a source below."
      >
        <Switch
          checked={enabled}
          label={enabled ? 'On' : 'Off'}
          onChange={(_, data) => {
            setSettings({ litEnabled: data.checked });
          }}
        />
      </Field>

      {!enabled ? null : (
        <>
          <MessageBar intent="info">
            <MessageBarBody>
              Your documents, your index, and your embeddings stay on your machine, and generation
              never uses the network. Literature search is the one exception: it sends only a search
              query you have seen and approved — never your document, your excerpts, or your
              prompts.
            </MessageBarBody>
          </MessageBar>

          <div className={styles.sources}>
            {SOURCES.map(({ key, label, hint }: SourceRow) => (
              <Field key={key} label={label} hint={hint}>
                <Switch
                  checked={sources[key]}
                  label={sources[key] ? 'On' : 'Off'}
                  onChange={(_, data) => {
                    setSettings({ litSources: { ...sources, [key]: data.checked } });
                  }}
                />
              </Field>
            ))}
          </div>

          <Field
            label="Retraction checking (Crossref)"
            hint="Strongly recommended. The only source of typed post-publication notices, so it can tell a correction from a retraction rather than collapsing both into one flag. It receives the DOIs of results being checked."
          >
            <Switch
              checked={verification}
              label={verification ? 'On' : 'Off'}
              onChange={(_, data) => {
                setSettings({ litVerification: data.checked });
              }}
            />
          </Field>

          <Field
            label="OpenAlex API key"
            hint="Free, and required since February 2026 — keys replaced the old email-based pool. Without one, OpenAlex allows only a trial amount per day and then stops answering, which looks like a search that suddenly finds nothing. Create an account at openalex.org and copy the key from Settings → API."
          >
            <Input
              type="password"
              value={openAlexKeyInput.value}
              onChange={openAlexKeyInput.onChange}
              onBlur={openAlexKeyInput.onBlur}
              onKeyDown={openAlexKeyInput.onKeyDown}
              placeholder="Paste your free key"
            />
          </Field>

          <Field
            label="Contact email (optional)"
            hint="Crossref and PubMed ask clients to identify themselves and give faster service to those that do. Blank uses the public pool instead — it is your address, and sending it is a choice. OpenAlex no longer uses this; it wants the key above."
            validationMessage={contactEmailInput.error}
            validationState={contactEmailInput.error === null ? 'none' : 'error'}
          >
            <Input
              value={contactEmailInput.value}
              onChange={contactEmailInput.onChange}
              onBlur={contactEmailInput.onBlur}
              onKeyDown={contactEmailInput.onKeyDown}
              placeholder="you@institution.edu"
            />
          </Field>

          <Field
            label="Query drafting model (optional)"
            hint="A normal text model, not an embedding model — it writes keywords from your selected passage, on your machine. Leave as “Same as the general model” unless you want a smaller, faster one for this. Ranking uses the separate embedding model set under Knowledge base."
          >
            <Select
              value={draftModel}
              onChange={(_, data) => {
                const trimmed = data.value.trim();
                setSettings({ litDraftModel: trimmed === '' ? null : trimmed });
              }}
            >
              <option value="">Same as the general model</option>
              {installed.map((model) => (
                <option key={model} value={model}>
                  {model}
                </option>
              ))}
            </Select>
          </Field>

          <Field
            label="Literature cache"
            hint="Search results are cached on this device for 24 hours, keyed by the query and sources you searched — up to 20 searches. It is a record of what you searched for, so it's treated as sensitive and only you can clear it."
          >
            <Button onClick={onClearCache}>Clear literature cache and search history</Button>
          </Field>

          <Caption1 className={styles.note}>
            Full text is never fetched from behind a paywall. Papers you cannot read are listed with
            a link so you can decide.
          </Caption1>
        </>
      )}
    </div>
  );
}
