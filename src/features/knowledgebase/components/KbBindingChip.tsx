/**
 * Inline knowledge-base binding chip for the chat composer row (ADR-020).
 *
 * Shows which KB collections are bound to the open document and lets the
 * author toggle collections in-place without leaving `ChatView`, with a
 * 1-click "Manage…" entry into the full Knowledge Base view.
 */
import type { ReactElement } from 'react';
import {
  Menu,
  MenuButton,
  MenuDivider,
  MenuItem,
  MenuItemCheckbox,
  MenuList,
  MenuPopover,
  MenuTrigger,
} from '@fluentui/react-components';
import { LibraryRegular } from '@fluentui/react-icons';
import { useKbCollections } from '../../../hooks/useKbQueries';
import { useSettingsStore } from '../../settings';
import { useDocumentBinding } from '../useDocumentBinding';

export interface KbBindingChipProps {
  /** Navigates to the Knowledge Base management view (`setView('knowledge-base')`). */
  onManage?: (() => void) | undefined;
}

function KbBindingChipMenu({ onManage }: KbBindingChipProps): ReactElement {
  const collections = useKbCollections(true);
  const { boundCollectionIds, bindingLoaded, toggleCollection } = useDocumentBinding();

  const all = collections.data ?? [];
  const boundNames = all
    .filter((collection) => boundCollectionIds.includes(collection.id))
    .map((collection) => collection.name);

  const label =
    boundCollectionIds.length === 0
      ? 'KB: None'
      : boundNames.length === 1 && boundCollectionIds.length === 1
        ? `KB: ${boundNames[0] ?? '1 collection'}`
        : `KB: ${String(boundCollectionIds.length)} ${boundCollectionIds.length === 1 ? 'collection' : 'collections'}`;

  const handleManage = (): void => {
    if (onManage !== undefined) {
      onManage();
      return;
    }
    const navButton =
      document.querySelector<HTMLElement>('header [aria-label="Knowledge base"]') ??
      document.querySelector<HTMLElement>('[aria-label="Knowledge base"]');
    navButton?.click();
  };

  return (
    <Menu
      checkedValues={{ collections: boundCollectionIds }}
      onCheckedValueChange={(_, data) => {
        if (data.name !== 'collections') return;
        const checkedSet = new Set(data.checkedItems);
        for (const collection of all) {
          const wasBound = boundCollectionIds.includes(collection.id);
          const isBound = checkedSet.has(collection.id);
          if (wasBound !== isBound) {
            void toggleCollection(collection.id, isBound);
          }
        }
      }}
    >
      <MenuTrigger disableButtonEnhancement>
        <MenuButton
          appearance="subtle"
          size="small"
          icon={<LibraryRegular />}
          aria-label={`Knowledge base collections (${label})`}
        >
          {label}
        </MenuButton>
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          {collections.isError ? (
            <MenuItem disabled>Companion not running</MenuItem>
          ) : collections.isLoading ? (
            <MenuItem disabled>Loading collections…</MenuItem>
          ) : all.length === 0 ? (
            <MenuItem disabled>No collections yet</MenuItem>
          ) : (
            all.map((collection) => (
              <MenuItemCheckbox
                key={collection.id}
                name="collections"
                value={collection.id}
                disabled={!bindingLoaded}
              >
                {collection.name}
              </MenuItemCheckbox>
            ))
          )}
          <MenuDivider />
          <MenuItem onClick={handleManage}>Manage…</MenuItem>
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}

export function KbBindingChip({ onManage }: KbBindingChipProps = {}): ReactElement | null {
  const kbEnabled = useSettingsStore((state) => state.kbEnabled);
  if (!kbEnabled) return null;
  return <KbBindingChipMenu onManage={onManage} />;
}
