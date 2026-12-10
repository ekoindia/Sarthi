import { test, expect, Page } from '@playwright/test'
import { loginAsBusinessAdmin, goToTeam, unique } from './helpers'

// Team screen: live search (matches email) + 3-way role filter (Operator / Admin /
// Standard) narrowing the roster as either changes (docs/product/changes/DESIGN-CHANGE.md, Toolbar +
// ToolbarSelect wiring in apps/web/src/features/settings/components/TeamPage.tsx).
//
// The seeded business_admin (docs/runbooks/first-run-seed.md §3.2) is the only user the app ships
// with in-business, so each test creates its own uniquely-emailed teammates through the
// real "+ Add user" flow first and then asserts on those known emails — this stays
// correct regardless of how much roster history has accumulated in the dev DB from
// earlier runs.

async function addTeamUser(page: Page, email: string, role: 'standard_user' | 'business_admin') {
  await page.getByRole('button', { name: '+ Add user' }).click()
  await page.getByTestId('team-email-input').fill(email)
  if (role === 'business_admin') {
    await page.getByTestId('team-role-business_admin').click()
  }
  await page.getByTestId('team-create-submit').click()
  await expect(page.getByTestId('team-credential-block')).toBeVisible()
  await page.getByTestId('team-handoff-done').click()
  await expect(roster(page).getByText(email)).toBeVisible()
}

// The nav bar also shows the signed-in admin's email (`app-user`), so every roster
// assertion below is scoped to the roster table itself, not the whole page.
function roster(page: Page) {
  return page.getByTestId('team-table')
}

test('search box narrows the roster live as the admin types, matching email', async ({ page }) => {
  await loginAsBusinessAdmin(page)
  await goToTeam(page)

  const email = `${unique('search-live')}@acme.test`
  await addTeamUser(page, email, 'standard_user')

  const search = page.getByPlaceholder('Search by email…')

  // Typing a substring that only this user's email contains narrows the list to just
  // them, live (no submit button, no reload) — the seeded admin drops out of view.
  await search.pressSequentially('search-live')
  await expect(roster(page).getByText(email)).toBeVisible()
  await expect(roster(page).getByText('admin@sample-business.example')).not.toBeVisible()

  // Narrowing further, to a substring nothing matches, shows the no-match empty state
  // and drops every row, including the one that matched a moment ago.
  await search.fill('zzz-nothing-matches-zzz')
  await expect(page.getByText('No one matches this filter.')).toBeVisible()
  await expect(page.getByTestId('team-row')).toHaveCount(0)

  // Clearing the search restores the full roster.
  await search.fill('')
  await expect(roster(page).getByText(email)).toBeVisible()
  await expect(roster(page).getByText('admin@sample-business.example')).toBeVisible()
})

test('role filter narrows the roster to the selected role, three ways', async ({ page }) => {
  await loginAsBusinessAdmin(page)
  await goToTeam(page)

  const adminEmail = `${unique('role-admin')}@acme.test`
  const standardEmail = `${unique('role-standard')}@acme.test`
  await addTeamUser(page, adminEmail, 'business_admin')
  await addTeamUser(page, standardEmail, 'standard_user')

  const roleFilter = page.getByLabel('Role')

  await roleFilter.selectOption('business_admin')
  await expect(roster(page).getByText(adminEmail)).toBeVisible()
  await expect(roster(page).getByText(standardEmail)).not.toBeVisible()

  await roleFilter.selectOption('standard_user')
  await expect(roster(page).getByText(standardEmail)).toBeVisible()
  await expect(roster(page).getByText(adminEmail)).not.toBeVisible()

  // No operator belongs to this business (operators seed with no business scope, per
  // docs/runbooks/first-run-seed.md §3.2/§5), so the Operator option legitimately narrows to
  // nothing — proving the filter actually re-queries the role, not just toggling a
  // pre-baked pair of buckets.
  await roleFilter.selectOption('operator')
  await expect(page.getByText('No one matches this filter.')).toBeVisible()
  await expect(page.getByText(adminEmail)).not.toBeVisible()
  await expect(page.getByText(standardEmail)).not.toBeVisible()

  await roleFilter.selectOption('all')
  await expect(roster(page).getByText(adminEmail)).toBeVisible()
  await expect(roster(page).getByText(standardEmail)).toBeVisible()
  await expect(roster(page).getByText('admin@sample-business.example')).toBeVisible()
})

test('search and role filter combine to narrow the roster together', async ({ page }) => {
  await loginAsBusinessAdmin(page)
  await goToTeam(page)

  const token = unique('combo')
  const matchEmail = `${token}-match@acme.test`
  const otherStandardEmail = `${unique('combo-other')}@acme.test`
  await addTeamUser(page, matchEmail, 'standard_user')
  await addTeamUser(page, otherStandardEmail, 'standard_user')

  await page.getByLabel('Role').selectOption('standard_user')
  await expect(roster(page).getByText(matchEmail)).toBeVisible()
  await expect(roster(page).getByText(otherStandardEmail)).toBeVisible()

  // Adding a search term on top of the role filter narrows further, to the intersection
  // of both — not just whichever control changed most recently.
  await page.getByPlaceholder('Search by email…').pressSequentially(token)
  await expect(roster(page).getByText(matchEmail)).toBeVisible()
  await expect(roster(page).getByText(otherStandardEmail)).not.toBeVisible()
  await expect(roster(page).getByText('admin@sample-business.example')).not.toBeVisible()
})
