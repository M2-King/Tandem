import { Files, ChartColumn, History, Users, Search } from 'lucide-react';

// Slim navigation rail on the left edge of the shell. Files toggles the
// explorer; Charts and Runs open the results area on that view (or close it
// when it is already showing).
function RailButton({ icon: Icon, label, pressed, onClick, badge }) {
  return (
    <button
      type="button"
      className="rail-btn"
      aria-label={label}
      aria-pressed={pressed}
      data-tooltip={label}
      data-tooltip-side="right"
      onClick={onClick}
    >
      <Icon size={19} strokeWidth={1.75} aria-hidden="true" />
      {badge && <span className="rail-dot" aria-hidden="true" />}
    </button>
  );
}

export default function NavRail({ filesOpen, onToggleFiles, searchOpen = false, onSearch, resultsOpen, resultsTab, onResultsView, newCharts, shared, home = false }) {
  const showing = (tab) => resultsOpen && resultsTab === tab;
  return (
    <nav className="rail" aria-label="Views">
      <div className="rail-capsule">
        {shared && (
          <>
            <RailButton icon={Users} label="Shared projects" pressed={shared.active} onClick={shared.onOpen} badge={shared.badge} />
            {!home && <span className="rail-sep" aria-hidden="true" />}
          </>
        )}
        {!home && (
        <>
        <RailButton
          icon={Files}
          label={filesOpen ? 'Hide files' : 'Show files'}
          pressed={filesOpen}
          onClick={onToggleFiles}
        />
        {onSearch && <RailButton icon={Search} label={searchOpen ? 'Hide search' : 'Search in files'} pressed={searchOpen} onClick={onSearch} />}
        <span className="rail-sep" aria-hidden="true" />
        <RailButton
          icon={ChartColumn}
          label={showing('Charts') ? 'Hide charts' : 'Show charts'}
          pressed={showing('Charts')}
          onClick={() => onResultsView('Charts')}
          badge={newCharts && !showing('Charts')}
        />
        <RailButton
          icon={History}
          label={showing('Runs') ? 'Hide runs' : 'Show runs'}
          pressed={showing('Runs')}
          onClick={() => onResultsView('Runs')}
        />
        </>
        )}
      </div>
    </nav>
  );
}
