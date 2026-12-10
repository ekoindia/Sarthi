import { useCallback, useEffect, useRef, useState } from 'react';
import { listUsers } from '../api/usersApi';
import { TeamApiError, type TeamUser } from '../types';

/** Fetches the caller's business's users and exposes `refetch` for post-mutation refresh
 * (mirrors apps/web/src/features/entities/hooks/useList.ts's shape, but this list has no
 * pagination/filters server-side — /api/v1/users always returns the full business roster). */
export function useTeamUsers(): {
  users: TeamUser[];
  loading: boolean;
  error: string | null;
  refetch: () => void;
} {
  const [users, setUsers] = useState<TeamUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);

  const load = useCallback(() => {
    const id = ++requestId.current;
    setLoading(true);
    listUsers()
      .then((res) => {
        if (id !== requestId.current) return;
        setUsers(res.users);
        setError(null);
      })
      .catch((err: unknown) => {
        if (id !== requestId.current) return;
        setError(err instanceof TeamApiError ? err.message : 'Failed to load your team.');
        setUsers([]);
      })
      .finally(() => {
        if (id === requestId.current) setLoading(false);
      });
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  return { users, loading, error, refetch: load };
}
