import { useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import type { AskQuestion, AskAnswer } from '../../src/lib/services/structured-chat/ask';
import type { Theme } from './theme';

export type ChatAsk = { key: string; id?: string; intro?: string; requestId?: string | number; questions: AskQuestion[] };

export function QuestionCard({ ask, theme: t, submit }: {
  ask: ChatAsk;
  theme: Theme;
  submit: (answers: AskAnswer[], text: string) => Promise<void>;
}) {
  const [answers, setAnswers] = useState<AskAnswer[]>(() =>
    ask.questions.map(() => ({ optionIds: [], other: '' })));
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const update = (index: number, value: AskAnswer) =>
    setAnswers(old => old.map((answer, i) => i === index ? value : answer));
  const labels = ask.questions.map((q,i) => [
    ...q.options.filter(o => answers[i].optionIds.includes(o.id)).map(o => o.label),
    answers[i].other.trim(),
  ].filter(Boolean).join(', '));
  const disabled = pending || !labels.every(Boolean);

  async function send() {
    setPending(true);
    setError('');
    try {
      const text = labels.length === 1 ? labels[0] :
        labels.map((label,i) => ask.questions[i].text + ' ' + label).join('\n');
      await submit(answers, text);
      setSent(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send answers.');
    } finally {
      setPending(false);
    }
  }

  if (sent) return <Text style={{color:t.textSecondary}}>Answers sent</Text>;
  return <View style={{marginTop:14,padding:14,gap:16,borderRadius:20,backgroundColor:t.card,borderWidth:1,borderColor:t.border}}>
    {ask.questions.map((q,i) => {
      const answer = answers[i];
      return <View key={i} style={{gap:8}}>
        {!!q.header && <Text style={{color:t.textSecondary}}>{q.header}</Text>}
        <Text style={{fontSize:17,fontWeight:'600',color:t.text}}>{q.text}</Text>
        {q.multiple && <Text style={{color:t.textSecondary}}>Choose all that apply</Text>}
        {q.options.map(o => {
          const selected = answer.optionIds.includes(o.id);
          return <Pressable key={o.id} disabled={pending} accessibilityRole={q.multiple?'checkbox':'radio'}
            accessibilityState={{checked:selected}}
            onPress={() => update(i, {
              optionIds: selected ? answer.optionIds.filter(id => id !== o.id)
                : q.multiple ? [...answer.optionIds,o.id] : [o.id],
              other: q.multiple ? answer.other : '',
            })}
            style={{padding:12,gap:4,borderRadius:14,backgroundColor:t.raised,borderWidth:1,borderColor:selected?t.text:t.border}}>
            <Text style={{color:t.text,fontWeight:'600'}}>{selected?'?  ':''}{o.label}</Text>
            {!!o.description && <Text style={{color:t.textSecondary}}>{o.description}</Text>}
          </Pressable>;
        })}
        {q.allowOther && <TextInput multiline maxLength={4000} editable={!pending}
          accessibilityLabel={q.text} placeholder={q.otherPlaceholder || 'Type your answer'}
          placeholderTextColor={t.textSecondary} value={answer.other}
          onChangeText={other => update(i,{other,optionIds:q.multiple || !other.trim()?answer.optionIds:[]})}
          style={{backgroundColor:t.raised,color:t.text,padding:12,borderRadius:14,maxHeight:120}}/>}
      </View>;
    })}
    {!!error && <Text accessibilityRole="alert" style={{color:t.error}}>{error}</Text>}
    <Pressable accessibilityRole="button" disabled={disabled} onPress={send}
      style={{padding:13,borderRadius:18,backgroundColor:t.accent,opacity:disabled?0.45:1}}>
      <Text style={{textAlign:'center',color:t.bg,fontWeight:'700'}}>{pending?'Sending?':'Submit answers'}</Text>
    </Pressable>
  </View>;
}
