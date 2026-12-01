import { useCallback, useEffect, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import {
  buildRoleNameMap,
  roleApi,
  type RoleNameMap,
} from '../api/roleApi';
import { useHostStore } from '../store/hostStore';
import { useDesktopConnectionStore } from '../connectivity/desktopConnectionAuthority';

const EMPTY_ROLE_NAMES: RoleNameMap = Object.freeze({});

/**
 * Role summaries are supplementary display metadata. A failed summary read must
 * not turn a valid Thread list into a false Thread error; callers fall back to
 * the existing type icon/title and never expose raw role ids.
 *
 * Refresh whenever the screen gains focus, and retry after Host connectivity
 * recovers so a transient launch/background outage does not leave role names
 * stale until the screen is remounted.
 */
export const useRoleNameMap = (): RoleNameMap => {
  const [snapshot, setSnapshot] = useState<{ generation: number; roles: RoleNameMap } | null>(null);
  const connectionStatus = useHostStore((state) => state.connectionStatus);

  const directDemanded = useDesktopConnectionStore(state => state.mode === 'direct' && state.demandedGeneration === state.generation && !state.transitioning);
  const generation = useDesktopConnectionStore(state => state.generation);
  const load = useCallback(async () => {
    if (!directDemanded) return;
    const current = () => { const state = useDesktopConnectionStore.getState(); return state.generation === generation && state.mode === 'direct' && !state.transitioning; };
    try {
      const roles = await roleApi.listRoleSummaries();
      if (current()) setSnapshot({ generation, roles: buildRoleNameMap(roles) });
    } catch {
      if (current()) setSnapshot(null);
    }
  }, [directDemanded, generation]);

  useFocusEffect(
    useCallback(() => {
      load().catch(() => undefined);
    }, [load]),
  );

  useEffect(() => {
    if (connectionStatus === 'connected') {
      load().catch(() => undefined);
    }
  }, [connectionStatus, load]);

  return directDemanded && snapshot?.generation === generation ? snapshot.roles : EMPTY_ROLE_NAMES;
};
