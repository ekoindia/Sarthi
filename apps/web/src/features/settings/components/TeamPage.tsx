import React, { useMemo, useState } from 'react';
import { ListHeader } from '../../entities/components/ListHeader';
import { Toolbar, ToolbarSelect } from '../../entities/components/Toolbar';
import { EmptyState, ErrorState } from '../../entities/components/EmptyState';
import { ActiveStatusPill } from '../../entities/components/StatusBadges';
import { AddUserDrawer } from './AddUserDrawer';
import { ConfirmDialog } from './ConfirmDialog';
import { useTeamUsers } from '../hooks/useTeamUsers';
import { setUserStatus } from '../api/usersApi';
import { useSession } from '../session/SessionContext';
import { TeamApiError, type TeamUser, type TeamUserRole } from '../types';

const ROLE_LABEL: Record<TeamUserRole, string> = {
  operator: 'Operator',
  business_admin: 'Admin',
  standard_user: 'Standard',
};

const ROLE_CLASS: Record<TeamUserRole, string> = {
  operator: 'efd-role-operator',
  business_admin: 'efd-role-admin',
  standard_user: 'efd-role-standard',
};

/**
 * Settings → Team: list/create/deactivate/reactivate the caller's business's users,
 * calling the four live `/api/v1/users` endpoints (docs/product/team-management-prd.md §2.1).
 * Only ever mounted for a business_admin (SettingsApp gates on role before this renders).
 */
export function TeamPage() {
  const session = useSession();
  const { users, loading, error, refetch } = useTeamUsers();
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [showAdd, setShowAdd] = useState(false);
  const [pendingAction, setPendingAction] = useState<{ user: TeamUser; next: 'active' | 'deactivated' } | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const activeAdminCount = useMemo(
    () => users.filter((u) => u.role === 'business_admin' && u.status === 'active').length,
    [users],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter((u) => {
      if (q && !u.email.toLowerCase().includes(q)) return false;
      if (roleFilter !== 'all' && u.role !== roleFilter) return false;
      if (statusFilter !== 'all' && u.status !== statusFilter) return false;
      return true;
    });
  }, [users, search, roleFilter, statusFilter]);

  async function confirmAction() {
    if (!pendingAction) return;
    setActionBusy(true);
    setActionError(null);
    try {
      await setUserStatus(pendingAction.user.id, pendingAction.next);
      setPendingAction(null);
      refetch();
    } catch (err) {
      setActionError(err instanceof TeamApiError ? err.message : 'Something went wrong, try again.');
    } finally {
      setActionBusy(false);
    }
  }

  return (
    <div>
      <ListHeader
        eyebrow="Settings · Access"
        title="Team"
        description={
          <>
            People who can sign in to <strong>{session.businessName ?? 'your business'}</strong>. You manage
            access for your own business only.
          </>
        }
        onCreate={() => setShowAdd(true)}
        createLabel="Add user"
        canCreate
      />

      <Toolbar
        search={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search by email…"
        count={filtered.length}
        countLabel={filtered.length === 1 ? 'person' : 'people'}
      >
        <ToolbarSelect
          label="Role"
          value={roleFilter}
          onChange={setRoleFilter}
          options={[
            { value: 'all', label: 'All roles' },
            { value: 'operator', label: 'Operator' },
            { value: 'business_admin', label: 'Admin' },
            { value: 'standard_user', label: 'Standard' },
          ]}
        />
        <ToolbarSelect
          label="Status"
          value={statusFilter}
          onChange={setStatusFilter}
          options={[
            { value: 'all', label: 'All statuses' },
            { value: 'active', label: 'Active' },
            { value: 'deactivated', label: 'Deactivated' },
          ]}
        />
      </Toolbar>

      {error && <ErrorState message={error} onRetry={refetch} />}
      {!error && !loading && filtered.length === 0 && users.length === 0 && (
        <EmptyState message="Just you so far. Add a teammate to give them their own login." />
      )}
      {!error && !loading && filtered.length === 0 && users.length > 0 && (
        <EmptyState message="No one matches this filter." />
      )}
      {!error && (loading || filtered.length > 0) && (
        <div className="efd-tablewrap" data-testid="team-table">
          <table className="efd-table">
            <thead>
              <tr>
                <th>User</th>
                <th>Role</th>
                <th>Status</th>
                <th>Added</th>
                <th aria-label="actions" />
              </tr>
            </thead>
            <tbody>
              {loading && users.length === 0 && (
                <tr>
                  <td colSpan={5}>
                    <EmptyState message="Loading…" />
                  </td>
                </tr>
              )}
              {filtered.map((u) => {
                const isSelf = u.id === session.userId;
                const isLastActiveAdmin = u.role === 'business_admin' && u.status === 'active' && activeAdminCount <= 1;
                return (
                  <tr key={u.id} data-testid="team-row">
                    <td>
                      <span className="efd-mono">{u.email}</span>
                    </td>
                    <td>
                      <span className={`efd-pill efd-rolepill ${ROLE_CLASS[u.role]}`}>{ROLE_LABEL[u.role]}</span>
                    </td>
                    <td>
                      <ActiveStatusPill status={u.status === 'active'} />
                    </td>
                    <td className="efd-mono">{new Date(u.created_at).toLocaleDateString()}</td>
                    <td>
                      <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', alignItems: 'center' }}>
                        {isSelf && <span className="efd-tag">You</span>}
                        {!isSelf && u.status === 'active' && (
                          <button
                            type="button"
                            className="efd-btn efd-sm efd-danger"
                            disabled={isLastActiveAdmin}
                            title={
                              isLastActiveAdmin
                                ? 'Your business needs at least one active admin. Add or promote another admin first.'
                                : undefined
                            }
                            onClick={() => setPendingAction({ user: u, next: 'deactivated' })}
                            data-testid={`team-deactivate-${u.id}`}
                          >
                            Deactivate
                          </button>
                        )}
                        {!isSelf && u.status === 'deactivated' && (
                          <button
                            type="button"
                            className="efd-btn efd-sm"
                            onClick={() => setPendingAction({ user: u, next: 'active' })}
                            data-testid={`team-reactivate-${u.id}`}
                          >
                            Reactivate
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {showAdd && (
        <AddUserDrawer businessName={session.businessName} onClose={() => setShowAdd(false)} onCreated={refetch} />
      )}

      {pendingAction && (
        <ConfirmDialog
          title={
            pendingAction.next === 'deactivated'
              ? `Deactivate ${pendingAction.user.email}?`
              : `Reactivate ${pendingAction.user.email}?`
          }
          body={
            pendingAction.next === 'deactivated'
              ? "They'll be signed out and can't sign in until reactivated. Their data and history stay intact."
              : "They'll be able to sign in again with their existing password."
          }
          confirmLabel={pendingAction.next === 'deactivated' ? 'Deactivate' : 'Reactivate'}
          confirmTone={pendingAction.next === 'deactivated' ? 'danger' : 'primary'}
          busy={actionBusy}
          error={actionError}
          onConfirm={confirmAction}
          onCancel={() => {
            setPendingAction(null);
            setActionError(null);
          }}
        />
      )}
    </div>
  );
}
