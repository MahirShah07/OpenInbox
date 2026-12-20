import { useState } from 'react';
import { NavLink, Navigate, Outlet, Route, Routes } from 'react-router';
import { Activity, Download, Globe, Inbox, KeyRound, LayoutGrid, PanelLeftClose, PanelLeftOpen, Plug, Settings, UsersRound, Waypoints } from 'lucide-react';
import { useSession } from '../../lib/session';
import { cn } from '../../lib/utils';
import { useOverview } from './data';
import { OverviewPage } from './OverviewPage';
import { UserDetailPage, UsersPage } from './UsersPage';
import { InboxDetailPage, InboxesPage } from './InboxesPage';
import { DomainsPage } from './DomainsPage';
import { IntegrationsPage } from './IntegrationsPage';
import { MailFlowPage } from './MailFlowPage';
import { ActivityPage } from './ActivityPage';
import { ImportExportPage } from './ImportExportPage';
import { ApiKeysPage } from './ApiKeysPage';
import { AdminSettingsPage } from './AdminSettingsPage';

const items = [
  { to: '/admin', label: 'Overview', Icon: LayoutGrid, end: true },
  { to: '/admin/inboxes', label: 'Inboxes', Icon: Inbox },
  { to: '/admin/users', label: 'Users', Icon: UsersRound },
  { to: '/admin/domains', label: 'Domains', Icon: Globe },
  { to: '/admin/integrations', label: 'Integrations', Icon: Plug },
  { to: '/admin/api-keys', label: 'API & SMTP', Icon: KeyRound },
  { to: '/admin/mailflow', label: 'Mail flow', Icon: Waypoints },
  { to: '/admin/import-export', label: 'Import & export', Icon: Download },
  { to: '/admin/activity', label: 'Activity', Icon: Activity },
  { to: '/admin/settings', label: 'Settings', Icon: Settings },
];

function AdminLayout() {
  const { data: session } = useSession();
  const [collapsed, setCollapsed] = useState(false);
  const [hoverOpen, setHoverOpen] = useState(false);
  // Problem counts for the Mail flow badge and the status card.
  const { data: o } = useOverview();
  const problems = o ? o.problems.unparsed + o.problems.failed + o.problems.domainErrors + o.problems.providerErrors : 0;

  const renderAsideContent = (isCompact: boolean, isOverlay = false) => (
    <>
      <nav className="scroll-thin flex gap-px overflow-x-auto p-2 md:flex-col md:px-2.5 md:py-3.5">
        <div className={cn('hidden h-[26px] items-center px-2.5 text-[11.5px] font-medium text-faint md:flex', isCompact ? 'justify-center px-0' : 'justify-between')}>
          {!isCompact && <span>Admin</span>}
          <button
            type="button"
            onClick={() => {
              setCollapsed((c) => !c);
              setHoverOpen(false);
            }}
            title={collapsed ? 'Pin sidebar open' : 'Collapse sidebar'}
            className="rounded p-1 text-faint transition-colors hover:bg-surface-2 hover:text-fg"
          >
            {collapsed && !isOverlay ? <PanelLeftOpen className="h-3.5 w-3.5" /> : <PanelLeftClose className="h-3.5 w-3.5" />}
          </button>
        </div>
        {items.map(({ to, label, Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            title={isCompact ? label : undefined}
            className={({ isActive }) =>
              cn(
                'flex h-8 shrink-0 items-center gap-2.5 rounded-[7px] px-2.5 text-[13px] transition-colors',
                isCompact && 'md:justify-center md:px-0',
                isActive ? 'bg-primary-soft font-semibold text-primary-text [&>svg]:text-primary-text' : 'text-muted hover:bg-surface-2 hover:text-fg [&>svg]:text-faint',
              )
            }
          >
            <Icon className="h-[15px] w-[15px] shrink-0" />
            {!isCompact && <span className="flex-1 truncate">{label}</span>}
            {!isCompact && to === '/admin/mailflow' && problems > 0 && <span className="grid h-[18px] min-w-[18px] place-items-center rounded-full bg-danger-soft px-[5px] text-[11px] font-semibold text-danger">{problems}</span>}
          </NavLink>
        ))}
      </nav>
      {!isCompact && (
        <div className="mx-2.5 mt-auto mb-3.5 hidden flex-col gap-0.5 rounded-[10px] border border-border bg-surface p-2.5 text-xs text-muted md:flex">
          {o && (
            <span className="flex items-center gap-1.5 font-medium text-fg">
              <span className={cn('h-[7px] w-[7px] rounded-full', problems ? 'bg-warning' : 'bg-success')} />
              {problems ? `${problems} ${problems === 1 ? 'problem needs' : 'problems need'} attention` : 'All systems normal'}
            </span>
          )}
          <span className="truncate">
            OpenInbox {session?.version} · {location.host}
          </span>
        </div>
      )}
    </>
  );

  return (
    <div className="relative flex h-full min-h-0 flex-col md:flex-row">
      <div
        className="relative flex shrink-0 flex-col md:h-full"
        onMouseEnter={() => collapsed && setHoverOpen(true)}
        onMouseLeave={() => setHoverOpen(false)}
      >
        <aside
          className={cn(
            'flex h-full shrink-0 flex-col border-b border-border bg-bg transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] md:border-r md:border-b-0',
            collapsed ? 'md:w-[60px]' : 'md:w-[232px]',
          )}
        >
          {renderAsideContent(collapsed)}
        </aside>
        {collapsed && (
          <aside
            className={cn(
              'hidden md:flex fixed md:absolute inset-y-0 left-0 z-40 w-[232px] flex-col border-r border-border bg-bg/95 backdrop-blur-xl shadow-2xl transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]',
              hoverOpen ? 'translate-x-0 opacity-100 pointer-events-auto' : '-translate-x-3 opacity-0 pointer-events-none',
            )}
          >
            {renderAsideContent(false, true)}
          </aside>
        )}
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1080px] px-4 pt-6 pb-12 sm:px-8 lg:px-12 lg:pt-8">
          <Outlet />
        </div>
      </div>
    </div>
  );
}

export default function AdminRoutes() {
  return (
    <Routes>
      <Route element={<AdminLayout />}>
        <Route index element={<OverviewPage />} />
        <Route path="inboxes" element={<InboxesPage />} />
        <Route path="inboxes/:id" element={<InboxDetailPage />} />
        <Route path="users" element={<UsersPage />} />
        <Route path="users/:id" element={<UserDetailPage />} />
        <Route path="domains" element={<DomainsPage />} />
        <Route path="integrations" element={<IntegrationsPage />} />
        <Route path="api-keys" element={<ApiKeysPage />} />
        <Route path="mailflow" element={<MailFlowPage />} />
        <Route path="import-export" element={<ImportExportPage />} />
        <Route path="activity" element={<ActivityPage />} />
        <Route path="settings" element={<AdminSettingsPage />} />
        <Route path="*" element={<Navigate to="/admin" replace />} />
      </Route>
    </Routes>
  );
}
