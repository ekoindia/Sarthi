import React from 'react';
import { useBusinessScope } from '../entities/components/BusinessScopeBar';
import { AreaHarness } from './AreaHarness';
import '../../ui/cards.css';

/**
 * The "Harness" tab of the Calls section: what is built behind the two calling features, what each saves (live from the database) and what is not
 * saved yet. It is a tab of its own so it is found in the same place as the calls it describes, instead of at the foot of a long page.
 */
export function CallsHarnessPage() {
  const { businessId, picker } = useBusinessScope();
  if (!businessId) return <div className="cd cd-light"><div className="cd-empty">{picker}Pick a business first.</div></div>;
  return (
    <div className="cd cd-light" data-testid="calls-harness-page">
      {picker}
      <AreaHarness businessId={businessId} area="rm_calls" />
      <div style={{ marginTop: 14 }}>
        <AreaHarness businessId={businessId} area="login_day" />
      </div>
    </div>
  );
}

export default CallsHarnessPage;
