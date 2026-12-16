import { type TSignalPerformanceGroup,useSignalPerformance } from './signal-performance';

const GroupTable = ({ title, groups }: { title: string; groups: TSignalPerformanceGroup[] }) => (
    <div className='ac-perf__group'>
        <h4>{title}</h4>
        {groups.length ? (
            <div className='ac-table-wrap'>
                <table className='ac-table'>
                    <thead>
                        <tr>
                            <th>Group</th>
                            <th>Generated</th>
                            <th>Executed</th>
                            <th>Won</th>
                            <th>Lost</th>
                            <th>Win rate</th>
                        </tr>
                    </thead>
                    <tbody>
                        {groups.map(group => (
                            <tr key={group.key}>
                                <td data-label='Group'>{group.key}</td>
                                <td data-label='Generated'>{group.generated}</td>
                                <td data-label='Executed'>{group.executed}</td>
                                <td data-label='Won'>{group.won}</td>
                                <td data-label='Lost'>{group.lost}</td>
                                <td data-label='Win rate'>
                                    {group.win_rate === null ? '—' : `${group.win_rate.toFixed(1)}%`}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        ) : (
            <p className='ac-muted'>No real signal trades yet.</p>
        )}
    </div>
);

/** Performance from real settled Deriv contracts only. */
const SignalPerformancePanel = () => {
    const stats = useSignalPerformance();
    return (
        <section className='ac-perf'>
            <div className='ac-perf__head'>
                <h3>Signal performance history</h3>
                <p className='ac-note'>
                    Only real Deriv contracts bought from a signal count as executed. Win rate uses settled contracts
                    only. Expired or unexecuted signals never count as trades.
                </p>
            </div>
            <div className='ac-perf__metrics'>
                <div>
                    <span>Signals generated</span>
                    <strong>{stats.generated}</strong>
                </div>
                <div>
                    <span>Executed trades</span>
                    <strong>{stats.executed}</strong>
                </div>
                <div>
                    <span>Settled outcomes</span>
                    <strong>{stats.settled}</strong>
                </div>
                <div>
                    <span>Winning trades</span>
                    <strong>{stats.won}</strong>
                </div>
                <div>
                    <span>Losing trades</span>
                    <strong>{stats.lost}</strong>
                </div>
                <div>
                    <span>Win rate</span>
                    <strong>{stats.win_rate === null ? '—' : `${stats.win_rate.toFixed(1)}%`}</strong>
                </div>
            </div>
            <div className='ac-perf__groups'>
                <GroupTable title='Performance by market' groups={stats.by_market} />
                <GroupTable title='Performance by contract type' groups={stats.by_contract} />
                <GroupTable title='Performance by signal strength' groups={stats.by_strength} />
            </div>
        </section>
    );
};

export default SignalPerformancePanel;
