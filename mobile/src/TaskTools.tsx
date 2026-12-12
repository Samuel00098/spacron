import React, { useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Linking, Modal, Pressable, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { GatewayClient } from './client';
import type { ProjectEntry } from './projectFilter';
import type { Theme } from './theme';

export type Section = 'tasks'|'prs'|'actions';
type Entry = {id:number; number:number; title:string; status:string; detail:string; url:string; updated:string; body?:string};

export default function TaskTools({theme:t,projects,project,choose,files,section,change,client,bottom}:{
  theme:Theme; projects:ProjectEntry[]; project?:ProjectEntry; choose:(id:string|null)=>void;
  files:(p:ProjectEntry)=>void; section:Section; change:(s:Section)=>void; client:GatewayClient|null; bottom:number;
}) {
  const [menu,setMenu] = useState(false);
  const [page,setPage] = useState(1);
  const [items,setItems] = useState<Entry[]>();
  const [error,setError] = useState('');
  const [revision,refresh] = useState(0);
  const id = project?.id;
  useEffect(()=>{
    let current = true;
    if (!client || !id || section==='tasks') return;
    setError(''); setItems(undefined);
    client.call<{items:Entry[]}>('tasks.github',{projectId:id,section,page},65000)
      .then(result=>{if(current) setItems(result.items);})
      .catch(e=>{if(current) setError(String(e.message || e));});
    const off = client.on((event,data)=>{
      if(event==='desktop.changed' && data?.scopes?.includes('tasks')) refresh(n=>n+1);
    });
    return ()=>{current=false; off();};
  },[id,section,page,revision,client]);
  function button(label:string,press:()=>void,active=false) {
    return <Pressable onPress={press} style={{flex:1,padding:11,borderRadius:14,backgroundColor:active?t.accent:t.raised}}>
      <Text numberOfLines={1} style={{color:active?t.onAccent:t.text,textAlign:'center',fontWeight:'600'}}>{label}</Text>
    </Pressable>;
  }
  const row = {flexDirection:'row' as const,gap:6,marginHorizontal:14,marginVertical:4};
  return <>
    <View style={row}>
      <View style={{flex:2,flexDirection:'row'}}>{button((project?.name || 'All projects')+'  \u25be',()=>setMenu(true))}</View>
      {project && client && button('Files',()=>files(project))}
    </View>
    <View style={row}>{button('Tasks',()=>change('tasks'),section==='tasks')}
      {button('PRs',()=>change('prs'),section==='prs')}{button('Actions',()=>change('actions'),section==='actions')}</View>
    <Modal visible={menu} animationType="slide" onRequestClose={()=>setMenu(false)}>
      <SafeAreaView style={{flex:1,backgroundColor:t.bg,padding:16}}>
        <View style={row}>{button('All projects',()=>{choose(null);setMenu(false);})}{button('Cancel',()=>setMenu(false))}</View>
        <FlatList data={projects} keyExtractor={p=>p.id} renderItem={({item})=>
          <Pressable onPress={()=>{choose(item.id);setMenu(false);}} style={{padding:15,borderBottomWidth:1,borderColor:t.border}}>
            <Text style={{color:item.id===id?t.accent:t.text,fontSize:17}}>{item.name}</Text>
            <Text style={{color:t.textSecondary}}>{item.path}</Text>
          </Pressable>}/>
      </SafeAreaView>
    </Modal>
    {section!=='tasks' && (!client || !id ?
      <Text style={{color:t.textSecondary,padding:22}}>{client?'Choose a project above to see its GitHub activity.':'Connect to your desktop to see GitHub activity.'}</Text> :
      <FlatList style={{flex:1}} contentContainerStyle={{padding:14,paddingBottom:bottom,gap:12}} data={items || []}
        onRefresh={()=>refresh(n=>n+1)} refreshing={false} key={page} keyExtractor={e=>String(e.id)}
        ListEmptyComponent={!items && !error ? <ActivityIndicator/> :
          <Text selectable style={{color:error?t.error:t.textSecondary}}>{error || 'No results on this page.'}</Text>}
        renderItem={({item})=><View style={{backgroundColor:t.card,padding:15,gap:7,borderRadius:16}}>
          <Text style={{color:t.textSecondary}}>#{item.number}   {item.status}   {new Date(item.updated).toLocaleString()}</Text>
          <Text selectable style={{color:t.text,fontWeight:'700',fontSize:17}}>{item.title}</Text>
          <Text style={{color:t.textSecondary}}>{item.detail}</Text>
          {!!item.body && <Text selectable numberOfLines={5} style={{color:t.text}}>{item.body}</Text>}
          {/^https?:\/\//i.test(item.url) && <Pressable onPress={()=>void Linking.openURL(item.url).catch(()=>setError('Cannot open link'))}>
            <Text style={{color:t.accent,paddingVertical:8}}>Open on GitHub</Text>
          </Pressable>}
        </View>}
        ListFooterComponent={<View style={row}>
          {page>1 && button('Previous',()=>setPage(page-1))}
          {button('Refresh',()=>refresh(n=>n+1))}
          {(items?.length ?? 0)>=30 && button('Next',()=>setPage(page+1))}
        </View>}/>)}
  </>;
}
