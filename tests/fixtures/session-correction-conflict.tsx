import { createRoot } from 'react-dom/client';
import { PersistencePhaseContext } from '../../app/ui/app-status';
import { createInitialState } from '../../app/reppy-data';
import TrainerRoutes from '../../app/trainer-routes';

const root = createRoot(document.getElementById('root')!);
const data = createInitialState();
const session = data.sessions.find(item => item.completedAt)!;
const render = (phase: 'idle' | 'saving' | 'error' = 'idle') => root.render(<PersistencePhaseContext value={phase}><TrainerRoutes path={`/trainer/sessions/${session.id}/edit`} data={{ ...data }}
  draftIdentity="correction-conflict" dispatch={() => { window.correctionQa.writes++; }}
  createStudentInvitation={null} StudentProfileComponent={() => null} /></PersistencePhaseContext>);
declare global { interface Window { correctionQa: { writes: number; remote: (name: string, phase?: 'idle' | 'saving' | 'error', weight?: number) => void } } }
window.correctionQa = {
  writes: 0,
  remote(name, phase, weight) {
    const next = structuredClone(session);
    next.workoutSnapshot.name = name;
    if (weight !== undefined) next.results[0].actualWeight = weight;
    data.sessions = [next];
    render(phase);
  },
};
render();
