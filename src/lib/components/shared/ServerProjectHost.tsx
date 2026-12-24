import { useEffect, useState } from 'react';
import ConfirmDialog from './ConfirmDialog';
import { useStore } from '$lib/react/useStore';
import { get } from '$lib/stores/storeCompat';
import { remoteConnections } from '$lib/stores/remoteWorkspace';
import { rememberServerProject, serverOfProject, serverQuestion, type ServerQuestion, type ServerAnswer } from '$lib/stores/serverProjects';
import { activeProjectId, projects } from '$lib/stores/workspace';

/**
 * Keeps the list of projects opened on servers and shows the questions asked
 * while one is being opened. Mounted once at the app root.
 */
export default function ServerProjectHost() {
  const question = useStore(serverQuestion);
  const projectId = useStore(activeProjectId);

  useEffect(() => {
    if (!projectId) return;
    const connId = serverOfProject(projectId, get(remoteConnections).map((c) => c.id));
    const project = connId ? get(projects).get(projectId) : undefined;
    if (connId && project) rememberServerProject(connId, project.name, project.root_path);
  }, [projectId]);

  return question && <Question key={question.title} question={question} />;
}

function Question({ question }: { question: ServerQuestion & { answer: (value: ServerAnswer) => void } }) {
  const [option, setOption] = useState(question.options?.[0] ?? null);
  const answer = (choice: ServerAnswer['choice']) => question.answer({ choice, option });
  return (
    <ConfirmDialog
      title={question.title}
      body={
        <>
          <p style={{ margin: 0 }}>{question.body}</p>
          {question.items && (
            <ul style={{ margin: '8px 0 0', paddingLeft: 18, maxHeight: 160, overflow: 'auto', overflowWrap: 'anywhere' }}>
              {question.items.map((item) => <li key={item}>{item}</li>)}
            </ul>
          )}
          {question.options && (
            <div role="radiogroup" aria-label={question.title} style={{ marginTop: 8, maxHeight: 180, overflow: 'auto' }}>
              {question.options.map((item) => (
                <label key={item} style={{ display: 'flex', gap: 8, padding: '4px 0', overflowWrap: 'anywhere' }}>
                  <input type="radio" name="server-copy" checked={option === item} onChange={() => setOption(item)} />
                  <span style={{ minWidth: 0 }}>{item}</span>
                </label>
              ))}
            </div>
          )}
        </>
      }
      confirmLabel={question.confirm}
      cancelLabel={question.cancel}
      alternative={question.alternative ? { label: question.alternative, onSelect: () => answer('alternative') } : undefined}
      onConfirm={() => answer('confirm')}
      onCancel={() => answer('cancel')}
    />
  );
}
