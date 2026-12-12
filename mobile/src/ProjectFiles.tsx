import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Image, Modal, Pressable, ScrollView, Share, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { WebView } from 'react-native-webview';
import type { GatewayClient } from './client';
import type { ProjectEntry } from './projectFilter';
import type { Theme } from './theme';
import { fileLink } from './fileLink';
import { parseMarkdown } from './markdown';
import { Reply } from './Reply';

type FileResult = { kind:'folder'; entries:{ name:string; folder:boolean }[] }
  | { kind:'text'; text:string } | { kind:'image'; uri:string };

function HtmlPage({ text }: { text:string }) {
  const policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";
  const doc = '<meta http-equiv="Content-Security-Policy" content="'+policy+'"><meta name="viewport" content="width=device-width, initial-scale=1">'+text;
  const html = '<meta name="viewport" content="width=device-width, initial-scale=1"><iframe sandbox="" style="position:fixed;inset:0;width:100%;height:100%;border:0" srcdoc="'+doc.replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;')+'"></iframe>';
  return <WebView source={{ html }} javaScriptEnabled={false} allowFileAccess={false} domStorageEnabled={false}
    originWhitelist={['*']} onShouldStartLoadWithRequest={({url}) => url === 'about:blank' || url === 'about:srcdoc'} />;
}

export default function ProjectFiles({ project, initial='', client, theme:t, close }: {
  project:ProjectEntry; initial?:string; client:GatewayClient; theme:Theme; close:()=>void;
}) {
  const [path, setPath] = useState(initial);
  const [revision, reload] = useState(0);
  const [file, setFile] = useState<FileResult>();
  const [error, setError] = useState('');
  const [search, filter] = useState('');
  const [source, showSource] = useState(false);
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    let active = true;
    setFile(undefined); setError('');
    client.call<FileResult>('projects.file',{projectId:project.id, relative:path},65000)
      .then(value => { if(active) setFile(value); })
      .catch(e => { if(active) setError(String(e.message || e)); });
    return () => { active = false; };
  }, [path, project.id, client, revision]);
  function open(next:string) {
    filter(''); showSource(false); setZoom(1); setPath(next);
  }
  const back = () => path ? open(path.split('/').slice(0,-1).join('/')) : close();
  const html = /\.html?$/i.test(path);
  const artifact = html || /\.(md|markdown|mdx)$/i.test(path);
  const scroll = useRef<ScrollView>(null);
  const offsets = useRef<Record<number,number>>({});
  const outline = useMemo(()=>file?.kind==='text' && artifact && !html ? parseMarkdown(file.text).flatMap((b,index)=>
    b.type==='heading' ? [{index,label:b.inline.map(n=>n.text).join('')}] : []) : [],[file,artifact,html]);
  const button = (label:string, action:()=>void) => <Pressable onPress={action} style={{backgroundColor:t.raised,borderRadius:14,padding:11}}>
    <Text style={{color:t.text,fontWeight:'600'}}>{label}</Text></Pressable>;
  return <Modal visible onRequestClose={back} animationType="slide">
    <SafeAreaView style={{flex:1,backgroundColor:t.bg,paddingHorizontal:12}}>
      <View style={{flexDirection:'row',alignItems:'center',gap:8,paddingVertical:10}}>
        {path ? button('Up',back) : null}
        <Pressable style={{flex:1}} onPress={()=>open('')}>
          <Text style={{color:t.text,fontWeight:'700',fontSize:17}} numberOfLines={1}>{project.name}</Text>
          <Text style={{color:t.textSecondary}} numberOfLines={2} ellipsizeMode="middle">{path || 'Project files'}</Text>
        </Pressable>
        <Pressable accessibilityLabel="Refresh file" hitSlop={8} onPress={()=>reload(n=>n+1)}><Ionicons name="refresh" size={22} color={t.text}/></Pressable>
        {button('Close',close)}
      </View>
      {error ? <Text selectable style={{color:t.error}}>{error}</Text> : !file ? <ActivityIndicator/> :
        file.kind==='folder' ? <>
          <TextInput placeholder="Filter this folder" placeholderTextColor={t.textSecondary} value={search} onChangeText={filter}
            style={{backgroundColor:t.card,color:t.text,padding:12,borderRadius:14}}/>
          <FlatList key={path} keyboardShouldPersistTaps="handled" data={file.entries.filter(e=>e.name.toLowerCase().includes(search.toLowerCase()))}
            keyExtractor={e=>e.name} ListEmptyComponent={<Text style={{color:t.textSecondary,padding:16}}>{search?'No matches':'Empty folder'}</Text>}
            renderItem={({item})=><Pressable onPress={()=>open(path ? path+'/'+item.name : item.name)}
              style={{flexDirection:'row',alignItems:'center',gap:12,paddingVertical:14,borderBottomWidth:1,borderColor:t.border}}>
              <Ionicons name={item.folder?'folder':'document-text-outline'} color={item.folder?t.accent:t.textSecondary} size={21}/>
              <Text style={{color:t.text,flex:1}}>{item.name}</Text>
            </Pressable>}/>
        </> : file.kind==='image' ? <>
          {button(zoom===1?'Zoom in':'Fit',()=>setZoom(zoom===1?2:1))}
          <ScrollView contentContainerStyle={{height:zoom===1?'100%':'200%'}}>
            <ScrollView horizontal contentContainerStyle={{width:zoom===1?'100%':'200%'}}>
              <Image resizeMode="contain" source={{uri:file.uri}} style={{width:'100%',height:'100%'}}/>
            </ScrollView>
          </ScrollView>
        </> : <>
          <View style={{flexDirection:'row',gap:8,paddingBottom:12}}>
            {artifact && button(source?'Artifact':'Source',()=>showSource(!source))}
            {button('Share text',()=>{void Share.share({message:file.text}).catch(e=>setError(String(e)));})}
          </View>
          {!source && outline.length>1 && <ScrollView horizontal style={{maxHeight:46}} contentContainerStyle={{gap:8}}>
            {outline.map(({index,label})=><View key={index}>{button(label,()=>scroll.current?.scrollTo({y:offsets.current[index] || 0}))}</View>)}
          </ScrollView>}
          {artifact && !source && html ? <HtmlPage text={file.text}/> :
            <ScrollView ref={scroll} key={String(source)} contentContainerStyle={{padding:6,paddingBottom:42}}>
              {artifact && !source ? <Reply heading={(i,y)=>{offsets.current[i]=y;}} localLink={href=>{
                  const next = fileLink(href,project.path,path);
                  return next===undefined ? undefined : ()=>open(next);
                }} text={file.text} theme={t}/> :
                <Text selectable style={{color:t.text,fontFamily:'monospace',fontSize:14,lineHeight:21}}>{file.text}</Text>}
            </ScrollView>}
        </>}
    </SafeAreaView>
  </Modal>;
}
