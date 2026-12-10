import React, { useEffect, useState } from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import { apiRequest } from '../../entities/api/http';
import { Card } from '../../../ui/cards';
import { CampaignProgressBody, type Campaign, type Progress } from '../../campaigns/CampaignsPage';

/** The campaign running for the circle being looked at, as it stands: how far it has got, scheme by scheme, and the CSPs behind. Shown only when the circle has one. */
export function CircleCampaign({ businessId, circle }: { businessId: string; circle: string }) {
  const [prog, setProg] = useState<Progress[] | null>(null);
  const inRouter = useInRouterContext();
  useEffect(() => {
    setProg(null);
    let live = true;
    apiRequest<{ campaigns: Campaign[] }>('/org/campaigns', { query: { businessId } })
      .then(async (r) => {
        const mine = r.campaigns.filter((c) => c.circle === circle && (c.status === 'active' || c.status === 'draft' || c.status === 'done')).slice(0, 2);
        const all = await Promise.all(mine.map((c) => apiRequest<Progress>('/org/campaign', { query: { businessId, id: c.id } })));
        if (live) setProg(all);
      })
      .catch(() => live && setProg([]));
    return () => { live = false; };
  }, [businessId, circle]);
  if (!prog || prog.length === 0) return null;
  return (
    <>
      {prog.map((p) => (
        <Card key={p.campaign.id} title={`Campaign in ${circle}: ${p.campaign.name}`} testid="circle-campaign"
          right={inRouter ? <Link className="cc-link" to="/campaigns">Open in Calls →</Link> : <a className="cc-link" href="/campaigns">Open in Calls →</a>}>
          <p className="hi-campaign-headline" style={{ margin: '0 0 6px', fontWeight: 700 }}>{p.headline}</p>
          <CampaignProgressBody prog={p} />
        </Card>
      ))}
    </>
  );
}

export default CircleCampaign;
