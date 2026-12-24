import { useState } from 'react';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import type { AskQuestion, AskAnswer } from '../../src/lib/services/structured-chat/ask';
import { pickFile, pickPhoto, type PickedFile } from './attachments';
import type { Theme } from './theme';

export type ChatAsk = { key: string; id?: string; intro?: string; requestId?: string | number; questions: AskQuestion[]; attachments?: boolean };
/** One photo or file, for the question at `index`. */
export type AskUpload = { index: number; name: string; photo?: string; file?: PickedFile };

export function QuestionCard({ ask, theme: t, compact, canAttach, onEditing, submit }: {
  ask: ChatAsk;
  compact: boolean;
  canAttach?: boolean;
  onEditing: (active: boolean) => void;
  theme: Theme;
  submit: (answers: AskAnswer[], text: string, upload?: AskUpload) => Promise<void>;
}) {
  const [answers, setAnswers] = useState<AskAnswer[]>(() =>
    ask.questions.map(() => ({ optionIds: [], other: '' })));
  const [upload, setUpload] = useState<AskUpload>();
  const [picking, setPicking] = useState(false);
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const update = (index: number, value: AskAnswer) =>
    setAnswers(old => old.map((answer, i) => i === index ? value : answer));
  const labels = ask.questions.map((q,i) => [
    ...q.options.filter(o => answers[i].optionIds.includes(o.id)).map(o => o.label),
    answers[i].other.trim(),
    upload?.index === i ? `Attached: ${upload.name}` : '',
  ].filter(Boolean).join(', '));
  const disabled = pending || picking || !labels.every(Boolean);

  async function attach(index: number, kind: 'photo' | 'file') {
    setPicking(true);
    setError('');
    try {
      if (kind === 'photo') {
        const photo = await pickPhoto();
        if (photo) setUpload({ index, name: 'Photo', photo });
      } else {
        const file = await pickFile();
        if (file) setUpload({ index, name: file.name, file });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not attach this.');
    } finally {
      setPicking(false);
    }
  }

  async function send() {
    setPending(true);
    setError('');
    try {
      const text = labels.length === 1 ? labels[0] :
        labels.map((label,i) => (i + 1) + '. ' + label).join('\n');
      await submit(answers, text, upload);
      setSent(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send answers.');
    } finally {
      setPending(false);
    }
  }

  const attachButton = (icon: keyof typeof Ionicons.glyphMap, label: string, hint: string, onPress: () => void) =>
    <Pressable accessibilityRole="button" accessibilityLabel={hint} disabled={pending || picking} onPress={onPress}
      style={{flexDirection:'row',alignItems:'center',gap:6,minHeight:36,maxWidth:'100%',paddingHorizontal:12,borderRadius:18,backgroundColor:t.raised,opacity:pending||picking?0.45:1}}>
      <Ionicons name={icon} size={16} color={t.textSecondary}/>
      <Text numberOfLines={1} ellipsizeMode="middle" style={{flexShrink:1,color:t.text}}>{label}</Text>
    </Pressable>;

  if (sent) return <Text style={{color:t.textSecondary}}>Answers sent</Text>;
  return <ScrollView keyboardShouldPersistTaps="handled" bounces={false}
    contentContainerStyle={{padding:compact?8:14,gap:compact?8:16}}
    style={{width:'100%',maxWidth:780,alignSelf:'center',flexGrow:0,flexShrink:1,borderRadius:20,backgroundColor:t.card,borderWidth:1,borderColor:t.border}}>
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
            <Text style={{color:t.text,fontWeight:'600'}}>{selected?'✓  ':''}{o.label}</Text>
            {!!o.description && <Text style={{color:t.textSecondary}}>{o.description}</Text>}
          </Pressable>;
        })}
        {q.allowOther && <TextInput multiline maxLength={4000} editable={!pending}
          onFocus={() => onEditing(true)} onBlur={() => onEditing(false)}
          accessibilityLabel={q.text} placeholder={q.otherPlaceholder || 'Type your answer'}
          placeholderTextColor={t.textSecondary} value={answer.other}
          onChangeText={other => update(i,{other,optionIds:q.multiple || !other.trim()?answer.optionIds:[]})}
          style={{backgroundColor:t.raised,color:t.text,padding:12,borderRadius:14,minHeight:44,maxHeight:compact?80:120}}/>}
        {q.allowOther && canAttach && <View style={{flexDirection:'row',flexWrap:'wrap',gap:8}}>
          {upload?.index === i ? attachButton('close', upload.name, 'Remove ' + upload.name, () => setUpload(undefined)) : <>
            {attachButton('image-outline', 'Photo', 'Attach a photo', () => void attach(i, 'photo'))}
            {attachButton('attach', 'File', 'Attach a file', () => void attach(i, 'file'))}
          </>}
        </View>}
      </View>;
    })}
    {!!error && <Text accessibilityRole="alert" style={{color:t.error}}>{error}</Text>}
    <Pressable accessibilityRole="button" disabled={disabled} onPress={send}
      style={{minHeight:44,justifyContent:'center',padding:10,borderRadius:18,backgroundColor:t.accent,opacity:disabled?0.45:1}}>
      <Text style={{textAlign:'center',color:t.bg,fontWeight:'700'}}>{pending?'Sending…':'Submit answers'}</Text>
    </Pressable>
  </ScrollView>;
}
