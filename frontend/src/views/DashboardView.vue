<script setup lang="ts">
import { useI18n } from '../i18n'
import { onMounted, onUnmounted, ref } from 'vue'
import VChart from 'vue-echarts'
import { use } from 'echarts/core'
import { CanvasRenderer } from 'echarts/renderers'
import { LineChart } from 'echarts/charts'
import { GridComponent, LegendComponent, TooltipComponent } from 'echarts/components'
import { useAuthStore } from '../stores/auth'
import { confirmAction } from '../services/confirm'
import HostNetworkPanel from '../components/HostNetworkPanel.vue'
<<<<<<< main
import RemoteAccessPanel from '../components/RemoteAccessPanel.vue'
import WireGuardDevicesPanel from '../components/WireGuardDevicesPanel.vue'
import SSHDevicesPanel from '../components/SSHDevicesPanel.vue'
=======
import RemoteAccessPanel from '../components/RemoteAccessPanel.vue'
>>>>>>> preprod
import { api, apiError } from '../services/api'
import { formatBytes as bytes, overviewGuestCount, overviewMemory, overviewPercent, overviewStatusLabel } from '../services/overview'

const { t, locale } = useI18n()
use([CanvasRenderer, LineChart, GridComponent, LegendComponent, TooltipComponent])

interface Server { id: string; name: string; baseUrl: string; lastStatus: 'unknown' | 'online' | 'offline' }
interface GuestInfo { vmid: number; name?: string; status: string; cpu?: number; maxcpu?: number; mem?: number; maxmem?: number; disk?: number; maxdisk?: number; uptime?: number }
interface StorageInfo { storage: string; type?: string; active?: number; enabled?: number; used?: number; total?: number; avail?: number }
interface RrdSample { time: number; cpu?: number; memused?: number; memtotal?: number; netin?: number; netout?: number }
interface TaskLogEntry { n: number; t: string }
interface SnapshotInfo { name: string; snaptime?: number; description?: string; vmstate?: boolean; parent?: string }
interface BackupInfo { volid: string; storage: string; format?: string; size?: number; ctime?: number; vmid?: number; notes?: string }
interface BackupStorage { storage: string }
interface TrackedTask { serverId: string; taskId: string; node: string; vmid: number; action: string; guestType?: 'qemu'|'lxc'; status?: 'running'|'stopped'|'unknown'; exitStatus?: string; startedAt?: string; finishedAt?: string; createdAt?: string }
interface TaskState { status: 'running' | 'stopped' | 'unknown'; exitstatus?: string; startedAt?: string; finishedAt?: string }
interface ResourceNode { node: string; status: string; maxcpu?: number; details?: { cpu?: number; uptime?: number; memory?: { used?: number; total?: number } }; qemu: GuestInfo[]; lxc: GuestInfo[]; storage: StorageInfo[]; rrd: RrdSample[]; rrdError?: string }
interface NodeInfo { node: string; status: string; maxcpu?: number }
interface OverviewNode { node: string; status: 'online'|'offline'|'partial'|'unknown'; cpuUsage?: number; maxCpu?: number; memoryUsed?: number; memoryTotal?: number; qemuCount?: number; lxcCount?: number; error?: string }
interface OverviewServer { id: string; name: string; baseUrl: string; status: 'online'|'offline'|'partial'; nodes: OverviewNode[]; nodeCount: number; onlineNodeCount: number; qemuCount: number|null; lxcCount: number|null; cpuCores: number|null; cpuUsagePercent: number|null; memoryUsed: number|null; memoryTotal: number|null; error?: string }
const auth=useAuthStore()
const servers=ref<Server[]>([]),selectedServer=ref(''),nodes=ref<NodeInfo[]>([]),resources=ref<ResourceNode[]>([])
const overviewServers=ref<OverviewServer[]>([]),overviewLoading=ref(false),overviewError=ref(''),overviewFetchedAt=ref('')
const fetchedAt=ref(''),refreshing=ref(false),autoRefresh=ref(true),refreshSeconds=30
const selectedGuest=ref<{node:string;type:'qemu'|'lxc';guest:GuestInfo}|null>(null)
const guestRrd=ref<RrdSample[]>([]),guestRrdError=ref(''),guestRrdLoading=ref(false)
const guestConfig=ref<Record<string,string|number|boolean>>({}),guestConfigError=ref(''),guestConfigLoading=ref(false)
const configEditorOpen=ref(false),configSaving=ref(false),configSaveError=ref(''),configSaveMessage=ref('')
const configForm=ref({name:'',cores:2,memory:2048,onboot:false})
const networkEditorOpen=ref(false),networkSaving=ref(false),networkSaveError=ref(''),networkSaveMessage=ref('')
const networkForm=ref({interfaceName:'net0',bridge:'',firewall:false,vlanTag:''}),networkInterfaces=ref<string[]>([])
const diskResizeOpen=ref(false),diskResizeSaving=ref(false),diskResizeError=ref(''),diskResizeMessage=ref('')
const diskResizeForm=ref({disk:'',increaseGb:10})
const timeframe=ref<'hour'|'day'|'week'|'month'|'year'>('hour')
const showForm=ref(false),loading=ref(false),testing=ref(false),error=ref(''),success=ref('')
const guestActionLoading=ref(false),guestActionMessage=ref('')
const activeTask=ref<TrackedTask|null>(null),taskState=ref<TaskState|null>(null),taskLog=ref<TaskLogEntry[]>([]),taskError=ref('')
const recentTasks=ref<TrackedTask[]>([]),tasksLoading=ref(false),tasksError=ref('')
const snapshots=ref<SnapshotInfo[]>([]),snapshotsLoading=ref(false),snapshotsError=ref(''),snapshotName=ref(''),snapshotDescription=ref(''),snapshotActionLoading=ref(false)
const backups=ref<BackupInfo[]>([]),backupStorages=ref<BackupStorage[]>([]),backupStorage=ref(''),backupsLoading=ref(false),backupsError=ref(''),backupMessage=ref(''),backupActionLoading=ref(false),restoreTargetVmid=ref<number>(200)
interface ProvisioningOptions { diskStorages:Array<{storage:string;content:string}>; templateStorages:Array<{storage:string}>; templates:Array<{volid:string;size?:number}>; isos:Array<{volid:string;size?:number}>; isoStorages:Array<{storage:string}> }
const showProvisioning=ref(false),provisioningLoading=ref(false),provisioningOptionsLoading=ref(false),provisioningError=ref(''),provisioningMessage=ref('')
const provisioningOptions=ref<ProvisioningOptions>({diskStorages:[],templateStorages:[],templates:[],isos:[],isoStorages:[]})
const provisioningForm=ref({type:'qemu' as 'qemu'|'lxc',node:'',vmid:100,name:'',cores:2,memory:2048,diskSizeGb:32,storage:'',template:'',iso:'',bridge:'vmbr0'})

let taskPollTimer: ReturnType<typeof setInterval> | undefined
let refreshTimer: ReturnType<typeof setInterval> | undefined
let overviewRefreshTimer: ReturnType<typeof setInterval> | undefined
const form=ref({name:'',baseUrl:'https://',username:'root@pam',tokenId:'',tokenSecret:''})
function chartOption(samples:RrdSample[]) {
 const times=samples.map(s=>new Date(s.time*1000).toLocaleTimeString(locale.value === 'en' ? 'en-US' : 'fr-FR', {month:timeframe.value==='year'?'short':undefined,day:timeframe.value==='year'?'numeric':undefined,hour:'2-digit',minute:'2-digit'}))
 const cpu=samples.map(s=>s.cpu===undefined?null:Math.round(s.cpu*1000)/10)
 const memory=samples.map(s=>s.memtotal?Math.round((s.memused??0)/s.memtotal*1000)/10:null)
 const netIn=samples.map(s=>s.netin===undefined?null:Math.round(s.netin/1048576*100)/100)
 const netOut=samples.map(s=>s.netout===undefined?null:Math.round(s.netout/1048576*100)/100)
 return { animation:false, tooltip:{trigger:'axis'}, legend:{textStyle:{color:'#cbd5e1'}}, grid:{left:48,right:52,top:34,bottom:42}, xAxis:{type:'category',data:times,axisLabel:{color:'#94a3b8',hideOverlap:true},axisLine:{lineStyle:{color:'#334155'}}}, yAxis:[{type:'value',min:0,max:100,axisLabel:{color:'#94a3b8',formatter:'{value}%'},splitLine:{lineStyle:{color:'#263449'}}},{type:'value',min:0,axisLabel:{color:'#94a3b8',formatter:'{value} MB/s'},splitLine:{show:false}}], series:[{name:'CPU',type:'line',smooth:true,showSymbol:false,data:cpu},{name:'RAM',type:'line',smooth:true,showSymbol:false,data:memory},{name:t('Réseau entrant'),type:'line',smooth:true,showSymbol:false,yAxisIndex:1,data:netIn},{name:t('Réseau sortant'),type:'line',smooth:true,showSymbol:false,yAxisIndex:1,data:netOut}] }
}
async function loadServers(){const r=await api.get<{servers:Server[]}>('/proxmox/servers');servers.value=r.data.servers}
async function loadOverview(silent=false){if(overviewLoading.value)return;overviewLoading.value=true;if(!silent)overviewError.value='';try{const r=await api.get<{servers:OverviewServer[];fetchedAt:string}>('/proxmox/overview');overviewServers.value=r.data.servers;overviewFetchedAt.value=r.data.fetchedAt;overviewError.value=''}catch(e){if(!silent)overviewError.value=apiError(e,t('Impossible de charger la vue multi-serveurs.'))}finally{overviewLoading.value=false}}
async function loadGuestRrd(){
 if(!selectedServer.value||!selectedGuest.value)return
 const guest=selectedGuest.value,serverId=selectedServer.value,period=timeframe.value
 const isCurrent=()=>selectedServer.value===serverId&&timeframe.value===period&&selectedGuest.value?.node===guest.node&&selectedGuest.value.guest.vmid===guest.guest.vmid&&selectedGuest.value.type===guest.type
 guestRrdLoading.value=true;guestRrdError.value='';guestRrd.value=[]
 try {
  const r=await api.get<{rrd:RrdSample[];rrdError?:string}>('/proxmox/servers/'+serverId+'/guests/'+encodeURIComponent(guest.node)+'/'+guest.type+'/'+guest.guest.vmid+'/rrd?timeframe='+period)
  if(isCurrent()){guestRrd.value=r.data.rrd??[];guestRrdError.value=r.data.rrdError??''}
 } catch(e) {if(isCurrent())guestRrdError.value=apiError(e,t('Historique de cette machine indisponible.'))}
 finally {if(isCurrent())guestRrdLoading.value=false}
}
async function loadGuestConfig(){
 if(!selectedServer.value||!selectedGuest.value)return
 const guest=selectedGuest.value,serverId=selectedServer.value
 guestConfigLoading.value=true;guestConfigError.value='';guestConfig.value={}
 try {
  const r=await api.get<{config:Record<string,string|number|boolean>}>('/proxmox/servers/'+serverId+'/guests/'+encodeURIComponent(guest.node)+'/'+guest.type+'/'+guest.guest.vmid+'/config')
  if(selectedServer.value===serverId&&selectedGuest.value?.node===guest.node&&selectedGuest.value.guest.vmid===guest.guest.vmid&&selectedGuest.value.type===guest.type)guestConfig.value=r.data.config??{}
 } catch(e) {
  if(selectedServer.value===serverId&&selectedGuest.value?.node===guest.node&&selectedGuest.value.guest.vmid===guest.guest.vmid&&selectedGuest.value.type===guest.type)guestConfigError.value=apiError(e,t('Configuration de cette machine indisponible.'))
 } finally {
  if(selectedServer.value===serverId&&selectedGuest.value?.node===guest.node&&selectedGuest.value.guest.vmid===guest.guest.vmid&&selectedGuest.value.type===guest.type)guestConfigLoading.value=false
 }
}
async function loadSnapshots(){
 if(!selectedServer.value||!selectedGuest.value)return
 const serverId=selectedServer.value,guest=selectedGuest.value
 const isCurrent=()=>selectedServer.value===serverId&&selectedGuest.value?.node===guest.node&&selectedGuest.value?.type===guest.type&&selectedGuest.value?.guest.vmid===guest.guest.vmid
 snapshotsLoading.value=true;snapshotsError.value=''
 try{
  const path='/proxmox/servers/'+serverId+'/guests/'+encodeURIComponent(guest.node)+'/'+guest.type+'/'+guest.guest.vmid+'/snapshots'
  const r=await api.get<{snapshots:SnapshotInfo[]}>(path)
  if(isCurrent())snapshots.value=r.data.snapshots??[]
 }catch(e){if(isCurrent())snapshotsError.value=apiError(e,t('Impossible de charger les snapshots.'))}
 finally{if(isCurrent())snapshotsLoading.value=false}
}
async function loadBackups(){
 if(!selectedServer.value||!selectedGuest.value)return
 const serverId=selectedServer.value,guest=selectedGuest.value
 const isCurrent=()=>selectedServer.value===serverId&&selectedGuest.value?.node===guest.node&&selectedGuest.value?.type===guest.type&&selectedGuest.value?.guest.vmid===guest.guest.vmid
 backupsLoading.value=true;backupsError.value=''
 try{
  const path='/proxmox/servers/'+serverId+'/guests/'+encodeURIComponent(guest.node)+'/'+guest.type+'/'+guest.guest.vmid+'/backups'
  const r=await api.get<{backups:BackupInfo[];backupStorages:BackupStorage[]}>(path)
  if(isCurrent()){
   backups.value=r.data.backups??[]
   backupStorages.value=r.data.backupStorages??[]
   if(!backupStorages.value.some(item=>item.storage===backupStorage.value))backupStorage.value=backupStorages.value[0]?.storage??''
  }
 }catch(e){if(isCurrent())backupsError.value=apiError(e,t('Impossible de charger les sauvegardes.'))}
 finally{if(isCurrent())backupsLoading.value=false}
}
async function runBackupAction(action:'create'|'restore',backup?:BackupInfo){
 if(!selectedServer.value||!selectedGuest.value||auth.user?.role!=='admin'||backupActionLoading.value)return
 const guest=selectedGuest.value,serverId=selectedServer.value
 const label=guest.guest.name||(guest.type==='qemu'?'VM ':'CT ')+guest.guest.vmid
 if(action==='create'){
  if(!backupStorage.value){backupsError.value=t('Aucun stockage compatible avec les sauvegardes.');return}
  if(!await confirmAction({title:'Sauvegarde',confirmLabel:'Lancer',danger:false,message:t('Lancer une sauvegarde de {label} sur {storage} ?',{label,storage:backupStorage.value})}))return
 }else{
  if(!backup)return
  if(!Number.isSafeInteger(restoreTargetVmid.value)||restoreTargetVmid.value<100||restoreTargetVmid.value>999999999||restoreTargetVmid.value===guest.guest.vmid){
   backupsError.value=t('Choisis un nouvel ID de VM/CT différent de celui de la source.');return
  }
  if(!await confirmAction({title:'Restauration',confirmLabel:'Restaurer',danger:false,message:t('Restaurer cette sauvegarde vers un nouvel ID {vmid} ? La machine source ne sera pas écrasée.',{vmid:restoreTargetVmid.value})}))return
 }
 backupActionLoading.value=true;backupsError.value='';backupMessage.value=''
 try{
  const base='/proxmox/servers/'+serverId+'/guests/'+encodeURIComponent(guest.node)+'/'+guest.type+'/'+guest.guest.vmid+'/backups'
  let r
  if(action==='create'){
   r=await api.post<{taskId:string;action:string;trackingWarning?:boolean}>(base,{storage:backupStorage.value})
  }else{
   r=await api.post<{taskId:string;action:string;targetVmid:number;trackingWarning?:boolean}>(base+'/restore',{archive:backup!.volid,targetVmid:restoreTargetVmid.value})
  }
  const taskVmid=action==='create'?guest.guest.vmid:restoreTargetVmid.value
  backupMessage.value=(action==='create'?t('Sauvegarde lancée.'):t('Restauration lancée vers l’ID {vmid}.',{vmid:taskVmid}))+' '+t('Tâche :')+' '+r.data.taskId+(r.data.trackingWarning?' — '+t('suivi local indisponible, consulte Proxmox.'):'')
  watchTask({serverId,taskId:r.data.taskId,node:guest.node,vmid:taskVmid,guestType:guest.type,action:r.data.action})
  void loadRecentTasks(serverId)
  void loadBackups()
 }catch(e){backupsError.value=apiError(e,t('Opération de sauvegarde impossible.'))}
 finally{backupActionLoading.value=false}
}
async function probeBackup(backup:BackupInfo){
 if(!selectedServer.value||!selectedGuest.value||auth.user?.role!=='admin'||backupActionLoading.value)return
 const guest=selectedGuest.value,serverId=selectedServer.value
 backupActionLoading.value=true;backupsError.value='';backupMessage.value=''
 try{
  const r=await api.post<{verification:{status:string}}>('/proxmox/servers/'+serverId+'/backup-evidence/probe',{node:guest.node,type:guest.type,vmid:guest.guest.vmid,storage:backup.storage,volid:backup.volid})
  backupMessage.value=t('Vérification enregistrée par Proxmox :')+' '+t(r.data.verification.status)
 }catch(e){backupsError.value=apiError(e,t('Vérification de sauvegarde indisponible.'))}
 finally{backupActionLoading.value=false}
}
async function runSnapshotAction(action:'create'|'delete'|'rollback',name?:string){
 if(!selectedServer.value||!selectedGuest.value||auth.user?.role!=='admin'||snapshotActionLoading.value)return
 const guest=selectedGuest.value,serverId=selectedServer.value
 const label=guest.guest.name||(guest.type==='qemu'?'VM ':'CT ')+guest.guest.vmid
 if(action==='delete'&&!await confirmAction({title:'Suppression de snapshot',confirmLabel:'Supprimer',danger:true,message:t('Supprimer définitivement le snapshot {name} de {label} ?',{name:name??'',label})}))return
 if(action==='rollback'&&!await confirmAction({title:'Restauration de snapshot',confirmLabel:'Restaurer',danger:true,message:t('Restaurer le snapshot {name} de {label} ? Les changements postérieurs seront perdus.',{name:name??'',label})}))return
 if(action==='create'&&!/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(snapshotName.value.trim())){snapshotsError.value=t('Nom invalide : 1 à 40 caractères, lettres, chiffres, point, tiret ou soulignement.');return}
 snapshotActionLoading.value=true;snapshotsError.value=''
 try{
  const base='/proxmox/servers/'+serverId+'/guests/'+encodeURIComponent(guest.node)+'/'+guest.type+'/'+guest.guest.vmid+'/snapshots'
  let r
  if(action==='create')r=await api.post<{taskId:string;action:string;trackingWarning?:boolean}>(base,{name:snapshotName.value.trim(),description:snapshotDescription.value.trim()||undefined})
  else if(action==='delete')r=await api.delete<{taskId:string;action:string;trackingWarning?:boolean}>(base+'/'+encodeURIComponent(name??''))
  else r=await api.post<{taskId:string;action:string;trackingWarning?:boolean}>(base+'/'+encodeURIComponent(name??'')+'/rollback')
  if(action==='create'){snapshotName.value='';snapshotDescription.value=''}
  watchTask({serverId,taskId:r.data.taskId,node:guest.node,vmid:guest.guest.vmid,guestType:guest.type,action:r.data.action})
  if(r.data.trackingWarning)snapshotsError.value=t('Opération lancée, mais le suivi local n’a pas pu être enregistré.')
  void loadRecentTasks(serverId)
  void loadSnapshots()
 }catch(e){snapshotsError.value=apiError(e,t('Opération de snapshot impossible.'))}
 finally{snapshotActionLoading.value=false}
}

async function loadProvisioningOptions(){
 if(!selectedServer.value||!provisioningForm.value.node)return
 provisioningOptionsLoading.value=true;provisioningError.value=''
 try{
  const path='/proxmox/servers/'+selectedServer.value+'/nodes/'+encodeURIComponent(provisioningForm.value.node)+'/provisioning-options'
  const r=await api.get<ProvisioningOptions>(path)
  provisioningOptions.value=r.data
  const compatible=r.data.diskStorages.filter(s=>s.content.split(',').includes(provisioningForm.value.type==='qemu'?'images':'rootdir'))
  if(!compatible.some(s=>s.storage===provisioningForm.value.storage))provisioningForm.value.storage=compatible[0]?.storage??''
  if(!r.data.templates.some(t=>t.volid===provisioningForm.value.template))provisioningForm.value.template=r.data.templates[0]?.volid??''
 }catch(e){provisioningError.value=apiError(e,t('Impossible de charger les stockages et modèles disponibles.'))}
 finally{provisioningOptionsLoading.value=false}
}
function openProvisioning(){
 if(!selectedServer.value||auth.user?.role!=='admin')return
 provisioningError.value='';provisioningMessage.value=''
 provisioningForm.value={type:'qemu',node:resources.value[0]?.node??'',vmid:100,name:'',cores:2,memory:2048,diskSizeGb:32,storage:'',template:'',iso:'',bridge:'vmbr0'}
 showProvisioning.value=true
 void loadProvisioningOptions()
}
async function createProvisionedGuest(){
 if(!selectedServer.value||auth.user?.role!=='admin'||provisioningLoading.value)return
 const f=provisioningForm.value
 if(!Number.isSafeInteger(f.vmid)||f.vmid<100||!Number.isSafeInteger(f.cores)||f.cores<1||!Number.isSafeInteger(f.memory)||f.memory<256||!Number.isSafeInteger(f.diskSizeGb)||!f.storage||!f.bridge.trim()){
  provisioningError.value=t('Vérifie les paramètres de la machine.');return
 }
 const kind=f.type==='qemu'?'VM QEMU':'conteneur LXC'
 if(!await confirmAction({title:'Création de machine',confirmLabel:'Créer',danger:false,message:t('Créer {kind} {name} (ID {vmid}) sur {node} ? La machine sera créée arrêtée.',{kind,name:f.name||f.vmid,vmid:f.vmid,node:f.node})}))return
 provisioningLoading.value=true;provisioningError.value='';provisioningMessage.value=''
 try{
  const payload=f.type==='qemu'
   ?{node:f.node,vmid:f.vmid,name:f.name,cores:f.cores,memory:f.memory,diskStorage:f.storage,diskSizeGb:f.diskSizeGb,bridge:f.bridge,...(f.iso?{iso:f.iso}:{})}
   :{node:f.node,vmid:f.vmid,hostname:f.name,cores:f.cores,memory:f.memory,template:f.template,rootfsStorage:f.storage,diskSizeGb:f.diskSizeGb,bridge:f.bridge}
  const path='/proxmox/servers/'+selectedServer.value+'/guests/'+f.type
  const response=await api.post<{taskId:string;action:string;trackingWarning?:boolean}>(path,payload)
  provisioningMessage.value=kind+' demandé. Tâche : '+response.data.taskId+(response.data.trackingWarning?' — suivi local indisponible.':'')
  watchTask({serverId:selectedServer.value,taskId:response.data.taskId,node:f.node,vmid:f.vmid,guestType:f.type,action:'create'})
  void loadRecentTasks(selectedServer.value)
  showProvisioning.value=false
  await loadResources()
 }catch(e){provisioningError.value=apiError(e,t('Création de la machine impossible.'))}
 finally{provisioningLoading.value=false}
}
async function loadRecentTasks(serverId=selectedServer.value){
 if(!serverId)return
 tasksLoading.value=true;tasksError.value=''
 try{
  const r=await api.get<{tasks:TrackedTask[]}>('/proxmox/servers/'+serverId+'/tasks?limit=20')
  if(selectedServer.value===serverId){
   recentTasks.value=r.data.tasks??[]
   if(!activeTask.value&&recentTasks.value.length){
    const latest=recentTasks.value[0]
    watchTask({...latest,serverId})
   }
  }
 }catch(e){if(selectedServer.value===serverId)tasksError.value=apiError(e,t('Historique des tâches indisponible.'))}
 finally{if(selectedServer.value===serverId)tasksLoading.value=false}
}
function selectRecentTask(task:TrackedTask){
 watchTask({...task,serverId:selectedServer.value})
}
function taskActionLabel(action:string){return action==='create'?'Création machine':action==='start'?'Démarrage':action==='shutdown'?'Arrêt propre':action==='reboot'?'Redémarrage':action==='snapshot-create'?'Création snapshot':action==='snapshot-delete'?'Suppression snapshot':action==='snapshot-rollback'?'Restauration snapshot':action==='backup-create'?'Création sauvegarde':action==='backup-restore'?'Restauration sauvegarde':action}
function taskStatusLabel(status?:string){return status==='running'?'En cours':status==='stopped'?'Terminée':status==='unknown'?'Inconnu':'Non vérifié'}
function stopTaskPolling(){if(taskPollTimer){clearInterval(taskPollTimer);taskPollTimer=undefined}}
async function refreshTask(){
 const task=activeTask.value
 if(!task)return
 try{
  const base='/proxmox/servers/'+task.serverId+'/tasks/'+encodeURIComponent(task.taskId)
  const [statusResponse,logResponse]=await Promise.all([
   api.get<{task:TaskState}>(base+'/status'),
   api.get<{log:TaskLogEntry[]}>(base+'/log?start=0&limit=200')
  ])
  if(activeTask.value?.taskId!==task.taskId||activeTask.value.serverId!==task.serverId)return
  taskState.value=statusResponse.data.task
  taskLog.value=logResponse.data.log??[]
  recentTasks.value=recentTasks.value.map(item=>item.taskId===task.taskId?{...item,...statusResponse.data.task}:item)
  taskError.value=''
  if(taskState.value.status==='stopped'){stopTaskPolling();if(task.action.startsWith('snapshot-')&&selectedGuest.value?.guest.vmid===task.vmid)void loadSnapshots();if(task.action.startsWith('backup-')&&selectedGuest.value&&selectedServer.value===task.serverId)void loadBackups()}
 }catch(e){if(activeTask.value?.taskId===task.taskId)taskError.value=apiError(e,t('Suivi de la tâche indisponible.'))}
}
function watchTask(task:TrackedTask){
 stopTaskPolling();activeTask.value=task;taskState.value=task.status?{status:task.status,exitstatus:task.exitStatus,startedAt:task.startedAt,finishedAt:task.finishedAt}:null;taskLog.value=[];taskError.value=''
 void refreshTask()
 if(task.status!=='stopped')taskPollTimer=setInterval(()=>void refreshTask(),3000)
}
async function runGuestAction(action:'start'|'shutdown'|'reboot'){
 if(!selectedServer.value||!selectedGuest.value||auth.user?.role!=='admin'||guestActionLoading.value)return
 const guest=selectedGuest.value
 const label=guest.guest.name||(guest.type==='qemu'?'VM ':'CT ')+guest.guest.vmid
 const prompts={start:'Démarrer',shutdown:'Arrêter proprement',reboot:'Redémarrer'}
 if(!await confirmAction({title:prompts[action],confirmLabel:prompts[action],danger:action!=='start',message:t(prompts[action])+' '+label+' ?'}))return
 guestActionLoading.value=true;guestActionMessage.value='';error.value=''
 try{
  const path='/proxmox/servers/'+selectedServer.value+'/guests/'+encodeURIComponent(guest.node)+'/'+guest.type+'/'+guest.guest.vmid+'/actions'
  const r=await api.post<{accepted:boolean;taskId:string;action:string;trackingWarning?:boolean}>(path,{action})
  guestActionMessage.value=prompts[action]+' demandé. Tâche Proxmox : '+r.data.taskId+(r.data.trackingWarning?' — Attention : suivi non enregistré localement, consulte Proxmox directement.':'')
  watchTask({serverId:selectedServer.value,taskId:r.data.taskId,node:guest.node,vmid:guest.guest.vmid,action})
  void loadRecentTasks(selectedServer.value)
  await loadResources()
 }catch(e){error.value=apiError(e,t('Action Proxmox impossible. Vérifie les permissions du token API.'))}
 finally{guestActionLoading.value=false}
}
function openGuestConfigEditor(){
 if(!selectedGuest.value||selectedGuest.value.guest.status!=='stopped'||auth.user?.role!=='admin')return
 configSaveError.value='';configSaveMessage.value=''
 configForm.value={
  name:String(guestConfig.value[selectedGuest.value.type==='qemu'?'name':'hostname']??selectedGuest.value.guest.name??''),
  cores:Number(guestConfig.value.cores??selectedGuest.value.guest.maxcpu??1),
  memory:Number(guestConfig.value.memory??2048),
  onboot:guestConfig.value.onboot===true||guestConfig.value.onboot===1||guestConfig.value.onboot==='1',
 }
 configEditorOpen.value=true
}
async function saveGuestConfig(){
 const guest=selectedGuest.value,serverId=selectedServer.value
 if(!guest||!serverId||auth.user?.role!=='admin'||configSaving.value)return
 const f=configForm.value
 if(!Number.isSafeInteger(f.cores)||f.cores<1||f.cores>64||!Number.isSafeInteger(f.memory)||f.memory<(guest.type==='qemu'?512:256)||f.memory>1048576||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(f.name)){
  configSaveError.value=t('Vérifie le nom, le nombre de cœurs et la mémoire.');return
 }
 if(!await confirmAction({title:'Configuration',confirmLabel:'Appliquer',danger:false,message:t('Appliquer la nouvelle configuration à {name} ? La machine doit rester arrêtée.',{name:guest.guest.name||guest.guest.vmid})}))return
 configSaving.value=true;configSaveError.value='';configSaveMessage.value=''
 try{
  const payload=guest.type==='qemu'?{name:f.name,cores:f.cores,memory:f.memory,onboot:f.onboot}:{hostname:f.name,cores:f.cores,memory:f.memory,onboot:f.onboot}
  await api.put('/proxmox/servers/'+serverId+'/guests/'+encodeURIComponent(guest.node)+'/'+guest.type+'/'+guest.guest.vmid+'/config',payload)
  configEditorOpen.value=false;configSaveMessage.value=t('Configuration mise à jour et journalisée.')
  await loadGuestConfig();await loadResources(true)
 }catch(e){configSaveError.value=apiError(e,t('Modification de la configuration impossible.'))}
 finally{configSaving.value=false}
}
function openGuestNetworkEditor(){
 if(!selectedGuest.value||selectedGuest.value.guest.status!=='stopped'||auth.user?.role!=='admin')return
 networkSaveError.value='';networkSaveMessage.value=''
 networkInterfaces.value=Object.keys(guestConfig.value).filter(key=>/^net(?:[0-9]|[12][0-9]|3[01])$/.test(key)&&typeof guestConfig.value[key]==='string').sort((a,b)=>Number(a.slice(3))-Number(b.slice(3)))
 if(!networkInterfaces.value.length){networkSaveError.value=t('Aucune interface réseau modifiable n’a été trouvée.');return}
 networkForm.value={interfaceName:networkInterfaces.value[0]!,bridge:'',firewall:false,vlanTag:''}
 loadNetworkInterface()
 networkEditorOpen.value=true
}
function loadNetworkInterface(){
 const raw=guestConfig.value[networkForm.value.interfaceName]
 if(typeof raw!=='string')return
 const options=raw.split(',').slice(1)
 const value=(key:string)=>options.find(option=>option.startsWith(key+'='))?.slice(key.length+1)??''
 networkForm.value={...networkForm.value,bridge:value('bridge'),firewall:value('firewall')==='1',vlanTag:value('tag')}
}
async function saveGuestNetwork(){
 const guest=selectedGuest.value,serverId=selectedServer.value
 if(!guest||!serverId||auth.user?.role!=='admin'||networkSaving.value)return
 const f=networkForm.value
 if(!networkInterfaces.value.includes(f.interfaceName)||!/^[A-Za-z0-9_.-]{1,64}$/.test(f.bridge)|| (f.vlanTag!==''&&(!/^[0-9]+$/.test(f.vlanTag)||Number(f.vlanTag)<1||Number(f.vlanTag)>4094))){
  networkSaveError.value=t('Bridge invalide ou VLAN hors plage (1 à 4094).');return
 }
 if(!await confirmAction({title:'Réseau',confirmLabel:'Appliquer',danger:false,message:t('Appliquer ces paramètres à {iface} : bridge {bridge}, pare-feu {firewall}, VLAN {vlan} ? La machine doit rester arrêtée.',{iface:f.interfaceName,bridge:f.bridge,firewall:t(f.firewall?'activé':'désactivé'),vlan:f.vlanTag||t('non défini')})}))return
 networkSaving.value=true;networkSaveError.value='';networkSaveMessage.value=''
 try{
  await api.put('/proxmox/servers/'+serverId+'/guests/'+encodeURIComponent(guest.node)+'/'+guest.type+'/'+guest.guest.vmid+'/network',{interfaceName:f.interfaceName,bridge:f.bridge,firewall:f.firewall,vlanTag:f.vlanTag===''?null:Number(f.vlanTag)})
  networkEditorOpen.value=false;networkSaveMessage.value=t('Configuration de {name} mise à jour et journalisée.',{name:f.interfaceName})
  await loadGuestConfig()
 }catch(e){networkSaveError.value=apiError(e,t('Modification de la configuration réseau impossible.'))}
 finally{networkSaving.value=false}
}
function availableResizeDisks(){
 if(!selectedGuest.value)return []
 const pattern=selectedGuest.value.type==='qemu'?/^(scsi|sata|virtio|ide)\\d+$/:/^(rootfs|mp\\d+)$/
 return Object.entries(guestConfig.value).filter(([key,value])=>pattern.test(key)&&typeof value==='string'&&/size=\\d+(?:\\.\\d+)?[KMGTP]?(?:i?B)?(?:,|$)/i.test(value)&&!/(?:^|,)media=cdrom(?:,|$)/.test(value)).map(([key,value])=>({key,description:String(value)}))
}
function openDiskResize(){
 if(!selectedGuest.value||selectedGuest.value.guest.status!=='stopped'||auth.user?.role!=='admin')return
 diskResizeError.value='';diskResizeMessage.value=''
 const disks=availableResizeDisks()
 diskResizeForm.value={disk:disks[0]?.key??'',increaseGb:10}
 diskResizeOpen.value=true
}
async function resizeGuestDisk(){
 const guest=selectedGuest.value,serverId=selectedServer.value,f=diskResizeForm.value
 if(!guest||!serverId||auth.user?.role!=='admin'||diskResizeSaving.value)return
 if(!availableResizeDisks().some(disk=>disk.key===f.disk)||!Number.isSafeInteger(f.increaseGb)||f.increaseGb<1||f.increaseGb>2048){
  diskResizeError.value=t('Choisis un disque existant et une augmentation comprise entre 1 et 2048 Go.');return
 }
 if(!await confirmAction({title:'Agrandissement de disque',confirmLabel:'Agrandir',danger:true,message:t('Augmenter {disk} de {size} Go ? Cette opération est irréversible : ProxOS ne réduit jamais la capacité du disque. La machine doit rester arrêtée.',{disk:f.disk,size:f.increaseGb})}))return
 diskResizeSaving.value=true;diskResizeError.value='';diskResizeMessage.value=''
 try{
  await api.put('/proxmox/servers/'+serverId+'/guests/'+encodeURIComponent(guest.node)+'/'+guest.type+'/'+guest.guest.vmid+'/disk/resize',{disk:f.disk,increaseGb:f.increaseGb})
  diskResizeOpen.value=false;diskResizeMessage.value=t('Demande d’agrandissement envoyée. Vérifie ensuite le partitionnement et le système de fichiers dans la machine.')
  await loadGuestConfig();await loadResources(true)
 }catch(e){diskResizeError.value=apiError(e,t('Agrandissement du disque impossible.'))}
 finally{diskResizeSaving.value=false}
}
function configLabel(key:string){return key.replace(/(\d+)/g,' $1').replace(/^./,letter=>letter.toUpperCase())}
function toggleGuest(node:string,type:'qemu'|'lxc',guest:GuestInfo){
 if(selectedGuest.value?.node===node&&selectedGuest.value.type===type&&selectedGuest.value.guest.vmid===guest.vmid){selectedGuest.value=null;guestRrd.value=[];guestRrdError.value='';guestConfig.value={};guestConfigError.value='';snapshots.value=[];snapshotsError.value='';snapshots.value=[];snapshotsError.value='';return}
 selectedGuest.value={node,type,guest};snapshots.value=[];snapshotsError.value='';backups.value=[];backupStorages.value=[];backupsError.value='';backupMessage.value='';void loadGuestRrd();void loadGuestConfig();void loadSnapshots();void loadBackups()
}
async function loadResources(silent=false) {
 if(!selectedServer.value||refreshing.value)return
 if(!silent)error.value=''
 refreshing.value=true
 try {
  const r=await api.get<{resources:ResourceNode[];fetchedAt:string}>('/proxmox/servers/'+selectedServer.value+'/resources?timeframe='+timeframe.value)
  resources.value=r.data.resources;fetchedAt.value=r.data.fetchedAt
  if(selectedGuest.value){
   const node=r.data.resources.find(item=>item.node===selectedGuest.value?.node)
   const list=selectedGuest.value.type==='qemu'?node?.qemu:node?.lxc
   const updated=list?.find(item=>item.vmid===selectedGuest.value?.guest.vmid)
   if(updated)selectedGuest.value={...selectedGuest.value,guest:updated}
  }
  if(!silent)success.value=t('Ressources actualisées.')
  await loadServers()
  if(!silent)void loadOverview(true)
  if(selectedGuest.value)void loadGuestRrd()
 } catch(e) { if(!silent)error.value=apiError(e,t('Impossible de récupérer les ressources Proxmox.')) }
 finally {refreshing.value=false}
}
function selectServer(id:string){stopTaskPolling();activeTask.value=null;taskState.value=null;taskLog.value=[];taskError.value='';recentTasks.value=[];tasksError.value='';selectedServer.value=id;resources.value=[];selectedGuest.value=null;guestRrd.value=[];guestRrdError.value='';guestConfig.value={};guestConfigError.value='';snapshots.value=[];snapshotsError.value='';backups.value=[];backupStorages.value=[];backupsError.value='';backupMessage.value='';if(id){void loadResources();void loadRecentTasks(id)}}
function percent(v?:number,t?:number){return v!==undefined&&t?Math.min(100,Math.round(v/t*100)):0}
function storageHealth(used?:number,total?:number){if(used===undefined||!total)return'Inconnu';const usage=percent(used,total);return usage>=90?'Critique':usage>=80?'À surveiller':'Normal'}
async function addServer(){error.value='';success.value='';loading.value=true;try{const r=await api.post<{server:Server}>('/proxmox/servers',form.value);servers.value.unshift(r.data.server);form.value={name:'',baseUrl:'https://',username:'root@pam',tokenId:'',tokenSecret:''};showForm.value=false;selectServer(r.data.server.id);void loadOverview(true);success.value=t('Serveur enregistré. Le secret est chiffré côté serveur.')}catch(e){error.value=apiError(e,t('Impossible d’enregistrer ce serveur.'))}finally{loading.value=false}}
async function testServer(){if(!selectedServer.value)return;error.value='';success.value='';testing.value=true;nodes.value=[];try{const r=await api.post<{version:string;nodes:NodeInfo[]}>('/proxmox/servers/'+selectedServer.value+'/test');nodes.value=r.data.nodes;success.value=t('Connexion réussie')+' — Proxmox VE '+r.data.version;await loadServers();await loadResources()}catch(e){error.value=apiError(e,t('Test de connexion impossible. Vérifie la configuration backend.'));await loadServers()}finally{testing.value=false}}
async function removeServer(){if(!selectedServer.value||!await confirmAction({title:'Supprimer le serveur',confirmLabel:'Supprimer',danger:true,message:t('Supprimer ce serveur enregistré ?')}))return;try{await api.delete('/proxmox/servers/'+selectedServer.value);servers.value=servers.value.filter(s=>s.id!==selectedServer.value);selectedServer.value='';resources.value=[];void loadOverview(true);success.value=t('Serveur supprimé.')}catch(e){error.value=apiError(e,t('Suppression impossible.'))}}
function startAutoRefresh(){if(refreshTimer)clearInterval(refreshTimer);if(overviewRefreshTimer)clearInterval(overviewRefreshTimer);refreshTimer=setInterval(()=>{if(autoRefresh.value&&selectedServer.value)void loadResources(true)},refreshSeconds*1000);overviewRefreshTimer=setInterval(()=>{if(autoRefresh.value)void loadOverview(true)},60_000)}
onMounted(async()=>{try{await Promise.all([loadServers(),loadOverview()]);if(servers.value.length&&!selectedServer.value){selectedServer.value=servers.value[0].id;await Promise.all([loadResources(),loadRecentTasks(servers.value[0].id)])}}catch(e){error.value=apiError(e,t('Impossible de charger les serveurs.'))}startAutoRefresh()})
onUnmounted(()=>{if(refreshTimer)clearInterval(refreshTimer);if(overviewRefreshTimer)clearInterval(overviewRefreshTimer);stopTaskPolling()})
</script>
<template>
<main class="dashboard">
<header class="topbar"><div><p class="eyebrow">{{ t("PROXOS / ESPACE DE GESTION") }}</p><h1>{{ t("Vue d’ensemble") }}</h1><p class="muted">{{ t('Bonjour') }} {{auth.user?.email}}. {{ t('Voici ton infrastructure.') }}</p></div></header>
<section class="welcome-card"><div><p class="eyebrow">{{ t("INFRASTRUCTURE") }}</p><h2>{{ servers.length }} {{ t('serveur(s) enregistré(s)') }}</h2><p class="muted">{{ t("Vue synthétique de tes hyperviseurs Proxmox.") }}</p></div><button v-if="auth.user?.role==='admin'" class="primary-button" @click="showForm=!showForm">{{showForm ? t('Fermer') : t('+ Créer VM / CT')}}</button></section>
<<<<<<< main
<RemoteAccessPanel v-if="auth.user?.role==='admin'" />
    <WireGuardDevicesPanel v-if="auth.user?.role==='admin'" />
    <SSHDevicesPanel v-if="auth.user?.role==='admin'" />
    <HostNetworkPanel v-if="auth.user?.role==='admin'" />
<section v-if="showForm&&auth.user?.role==='admin'" class="panel form-panel"><h2>{{ t("Nouvelle connexion Proxmox") }}</h2><p class="muted">{{ t("Utilise un API Token avec les permissions minimales nécessaires. Le secret est chiffré côté serveur.") }}</p><form class="server-form" @submit.prevent="addServer"><label>{{ t("Nom du serveur") }}<input v-model.trim="form.name" required maxlength="80" :placeholder="t('Mon Proxmox')"></label><label>{{ t("URL HTTPS") }}<input v-model.trim="form.baseUrl" required type="url" placeholder="https://192.168.1.10:8006"></label><label>{{ t("Utilisateur Proxmox") }}<input v-model.trim="form.username" required placeholder="proxos@pve"></label><label>{{ t("Identifiant du token") }}<input v-model.trim="form.tokenId" required placeholder="proxos-token"></label><label class="wide-field">{{ t("Secret du token") }}<input v-model="form.tokenSecret" required type="password" autocomplete="off" :placeholder="t('Secret API Token')"></label><button class="primary-button" type="submit" :disabled="loading">{{loading ? t('Enregistrement…') : t('Enregistrer le serveur')}}</button></form></section>
=======
<RemoteAccessPanel v-if="auth.user?.role==='admin'" />
    <HostNetworkPanel v-if="auth.user?.role==='admin'" />
<section v-if="showForm&&auth.user?.role==='admin'" class="panel form-panel"><h2>{{ t("Nouvelle connexion Proxmox") }}</h2><p class="muted">{{ t("Utilise un API Token avec les permissions minimales nécessaires. Le secret est chiffré côté serveur.") }}</p><form class="server-form" @submit.prevent="addServer"><label>{{ t("Nom du serveur") }}<input v-model.trim="form.name" required maxlength="80" :placeholder="t('Mon Proxmox')"></label><label>{{ t("URL HTTPS") }}<input v-model.trim="form.baseUrl" required type="url" placeholder="https://192.168.1.10:8006"></label><label>{{ t("Utilisateur Proxmox") }}<input v-model.trim="form.username" required placeholder="proxos@pve"></label><label>{{ t("Identifiant du token") }}<input v-model.trim="form.tokenId" required placeholder="proxos-token"></label><label class="wide-field">{{ t("Secret du token") }}<input v-model="form.tokenSecret" required type="password" autocomplete="off" :placeholder="t('Secret API Token')"></label><button class="primary-button" type="submit" :disabled="loading">{{loading ? t('Enregistrement…') : t('Enregistrer le serveur')}}</button></form></section>
>>>>>>> preprod
<p v-if="error" class="notice error-notice" role="alert">{{error}}</p><p v-if="success" class="notice success-notice" role="status">{{success}}</p>
<section v-if="servers.length" class="panel overview-panel" aria-labelledby="overview-title">
 <div class="section-heading"><div><p class="eyebrow">{{ t("SUPERVISION") }}</p><h2 id="overview-title">{{ t("Vue multi-serveurs") }}</h2><p class="muted">{{overviewServers.filter(server=>server.status==='online').length}}/{{overviewServers.length}} {{ t('serveurs accessibles') }} · {{ t('actualisé') }} {{overviewFetchedAt?new Date(overviewFetchedAt).toLocaleTimeString(locale === 'en' ? 'en-US' : 'fr-FR'):'—'}}</p></div><button class="text-button" :disabled="overviewLoading" @click="loadOverview()">{{overviewLoading ? t('Actualisation…') : t('Actualiser')}}</button></div>
 <p v-if="overviewError" class="notice error-notice" role="alert">{{overviewError}}</p>
 <p v-if="overviewLoading&&!overviewServers.length" class="muted" role="status">{{ t("Récupération des métriques…") }}</p>
 <div v-else class="overview-grid">
  <article v-for="server in overviewServers" :key="server.id" class="overview-card">
   <header class="overview-card-heading"><div><h3>{{server.name}}</h3><small>{{server.baseUrl}}</small></div><span class="overview-status" :class="server.status">{{overviewStatusLabel(server.status, locale)}}</span></header>
   <p v-if="server.error" class="notice error-notice overview-error">{{server.error}}</p>
   <div class="overview-metrics">
    <div><span>{{ t("Nœuds") }}</span><strong>{{server.onlineNodeCount}} / {{server.nodeCount}}</strong></div>
    <div><span>{{ t("VM QEMU") }}</span><strong>{{overviewGuestCount(server.qemuCount)}}</strong></div>
    <div><span>{{ t("Conteneurs LXC") }}</span><strong>{{overviewGuestCount(server.lxcCount)}}</strong></div>
    <div><span>{{ t("CPU") }}</span><strong>{{overviewPercent(server.cpuUsagePercent)}}</strong><small>{{overviewGuestCount(server.cpuCores)}} vCPU</small></div>
    <div><span>{{ t("Mémoire") }}</span><strong>{{overviewPercent(server.memoryUsed!==null&&server.memoryTotal?server.memoryUsed/server.memoryTotal*100:null)}}</strong><small>{{overviewMemory(server.memoryUsed,server.memoryTotal)}}</small></div>
   </div>
   <ul class="overview-node-list">
    <li v-for="node in server.nodes" :key="node.node">
     <span><strong>{{node.node}}</strong><small>{{overviewStatusLabel(node.status, locale)}}</small></span>
     <span class="overview-node-metrics">CPU {{overviewPercent(node.cpuUsage===undefined?null:node.cpuUsage*100)}} · RAM {{overviewMemory(node.memoryUsed,node.memoryTotal)}} · VM {{overviewGuestCount(node.qemuCount)}} / CT {{overviewGuestCount(node.lxcCount)}}</span>
     <small v-if="node.error" class="overview-node-error">{{node.error}}</small>
    </li>
   </ul>
   <button class="text-button overview-open" @click="selectServer(server.id)">{{ t("Ouvrir le détail du serveur →") }}</button>
  </article>
 </div>
</section>
<section v-if="servers.length" class="panel server-panel"><div class="section-heading"><div><p class="eyebrow">{{ t("MES HYPERVISEURS") }}</p><h2>{{ t("Serveurs Proxmox") }}</h2></div><span class="muted">{{ servers.length }} {{ t('total') }}</span></div>
<div class="server-toolbar"><select :value="selectedServer" :aria-label="t('Sélectionner un serveur')" @change="selectServer(($event.target as HTMLSelectElement).value)"><option value="">{{ t("Sélectionner un serveur") }}</option><option v-for="s in servers" :key="s.id" :value="s.id">{{s.name}} — {{s.baseUrl}}</option></select><button class="primary-button" :disabled="!selectedServer||refreshing" @click="loadResources()">{{refreshing ? t('Actualisation…') : t('Actualiser maintenant')}}</button><button v-if="auth.user?.role==='admin'" class="text-button" :disabled="!selectedServer||testing" @click="testServer">{{testing ? t('Test…') : t('Tester la connexion')}}</button><button v-if="auth.user?.role==='admin'" class="primary-button" :disabled="!selectedServer||!resources.length" @click="openProvisioning">{{ t("+ Créer VM / CT") }}</button><button v-if="auth.user?.role==='admin'" class="danger-button" :disabled="!selectedServer" @click="removeServer">{{ t("Supprimer") }}</button></div>
<p v-if="provisioningMessage" class="notice success-notice" role="status">{{provisioningMessage}}</p>
<div v-if="showProvisioning&&auth.user?.role==='admin'" class="panel provisioning-panel">
 <div class="section-heading"><div><p class="eyebrow">{{ t("DÉPLOIEMENT") }}</p><h3>{{ t("Créer une VM ou un conteneur") }}</h3></div><button class="text-button" @click="showProvisioning=false">{{ t("Fermer") }}</button></div>
 <p class="muted">{{ t("Les machines sont créées arrêtées. Les identifiants sont vérifiés dans tout le cluster avant envoi.") }}</p>
 <form class="provisioning-form" @submit.prevent="createProvisionedGuest">
  <label>{{ t("Type") }}<select v-model="provisioningForm.type" @change="provisioningForm.storage='';void loadProvisioningOptions()"><option value="qemu">{{ t("VM QEMU") }}</option><option value="lxc">{{ t("Conteneur LXC") }}</option></select></label>
  <label>{{ t("Nœud") }}<select v-model="provisioningForm.node" required @change="void loadProvisioningOptions()"><option v-for="node in resources" :key="node.node" :value="node.node">{{node.node}}</option></select></label>
  <label>{{ t("ID VM/CT") }}<input v-model.number="provisioningForm.vmid" type="number" min="100" max="999999999" step="1" required></label>
  <label>{{t(provisioningForm.type === 'qemu' ? 'Nom de la VM' : 'Hostname du conteneur')}}<input v-model.trim="provisioningForm.name" required maxlength="63" pattern="[A-Za-z0-9][A-Za-z0-9._-]*"></label>
  <label>{{ t("VCPU") }}<input v-model.number="provisioningForm.cores" type="number" min="1" max="64" required></label>
  <label>{{ t("RAM (MiB)") }}<input v-model.number="provisioningForm.memory" type="number" :min="provisioningForm.type==='qemu'?512:256" max="1048576" required></label>
  <label>{{ t("Disque (Go)") }}<input v-model.number="provisioningForm.diskSizeGb" type="number" :min="provisioningForm.type==='qemu'?8:2" max="4096" required></label>
  <label v-if="provisioningForm.type==='qemu'">{{ t("Image ISO (facultatif)") }}<select v-model="provisioningForm.iso"><option value="">{{ t("Aucune ISO") }}</option><option v-for="iso in provisioningOptions.isos" :key="iso.volid" :value="iso.volid">{{iso.volid}}</option></select></label>
  <label>{{ t("Stockage") }}<select v-model="provisioningForm.storage" required><option v-for="storage in provisioningOptions.diskStorages.filter(s=>s.content.split(',').includes(provisioningForm.type==='qemu'?'images':'rootdir'))" :key="storage.storage" :value="storage.storage">{{storage.storage}}</option></select></label>
  <label v-if="provisioningForm.type==='lxc'">{{ t("Modèle système") }}<select v-model="provisioningForm.template" required><option v-for="template in provisioningOptions.templates" :key="template.volid" :value="template.volid">{{template.volid}}</option></select></label>
  <label>{{ t("Bridge réseau") }}<input v-model.trim="provisioningForm.bridge" required maxlength="64" placeholder="vmbr0"></label>
  <p v-if="provisioningOptionsLoading" class="muted">{{ t("Chargement des stockages et modèles…") }}</p>
  <p v-if="provisioningError" class="notice error-notice" role="alert">{{provisioningError}}</p>
  <button class="primary-button" type="submit" :disabled="provisioningLoading||provisioningOptionsLoading||!provisioningForm.node||!provisioningForm.storage||(provisioningForm.type==='lxc'&&!provisioningForm.template)">{{provisioningLoading ? t('Création…') : t('Créer la machine')}}</button>
 </form>
</div>
<div class="refresh-status"><label class="toggle-label"><input v-model="autoRefresh" type="checkbox">{{ t("Actualisation automatique (30 s)") }}</label><label class="toggle-label">{{ t("Historique") }}<select v-model="timeframe" :disabled="refreshing" @change="loadResources()"><option value="hour">{{ t("1 heure") }}</option><option value="day">{{ t("24 heures") }}</option><option value="week">{{ t("7 jours") }}</option><option value="month">{{ t("30 jours") }}</option><option value="year">{{ t("1 an") }}</option></select></label><small class="muted">{{ t('Dernière mise à jour :') }} {{fetchedAt?new Date(fetchedAt).toLocaleTimeString(locale === 'en' ? 'en-US' : 'fr-FR'):'—'}}</small></div>
<div class="server-list"><article v-for="s in servers" :key="s.id" class="server-row" :class="{selected:selectedServer===s.id}" @click="selectServer(s.id)"><span class="server-dot" :class="s.lastStatus"></span><div><strong>{{s.name}}</strong><small>{{s.baseUrl}}</small></div><span class="status-text">{{t(s.lastStatus === 'online' ? 'En ligne' : s.lastStatus === 'offline' ? 'Hors ligne' : 'Non testé')}}</span></article></div>
<section v-if="selectedServer" class="task-history">
 <div class="section-heading"><div><p class="eyebrow">{{ t("OPÉRATIONS") }}</p><h3>{{ t("Dernières tâches Proxmox") }}</h3></div><button class="text-button" :disabled="tasksLoading" @click="loadRecentTasks()">{{tasksLoading ? t('Chargement…') : t('Actualiser')}}</button></div>
 <p v-if="tasksError" class="notice error-notice">{{tasksError}}</p>
 <p v-else-if="tasksLoading&&!recentTasks.length" class="muted">{{ t("Chargement de l’historique…") }}</p>
 <p v-else-if="!recentTasks.length" class="muted">{{ t("Aucune tâche enregistrée pour ce serveur.") }}</p>
 <div v-else class="task-history-list">
  <button v-for="task in recentTasks" :key="task.taskId" class="task-history-row" :class="{selected:activeTask?.taskId===task.taskId}" @click="selectRecentTask(task)">
   <span><strong>{{ t(taskActionLabel(task.action)) }} · {{task.guestType==='qemu'?'VM':'CT'}} {{task.vmid}}</strong><small>{{task.node}} · {{task.createdAt ? new Date(task.createdAt).toLocaleString(locale === 'en' ? 'en-US' : 'fr-FR') : t('Date inconnue')}}</small></span>
   <span class="task-history-status">{{t(taskStatusLabel(task.status))}}</span>
  </button>
 </div>
 <div v-if="activeTask&&activeTask.serverId===selectedServer" class="task-tracker" aria-live="polite">
  <div class="section-heading"><div><h3>{{ t("Journal de la tâche") }}</h3><small class="muted">{{activeTask.taskId}}</small></div><strong>{{t(taskStatusLabel(taskState?.status))}}</strong></div>
  <p v-if="taskState?.exitstatus" class="muted">{{ t('Résultat :') }} {{taskState.exitstatus}}</p>
  <p v-if="taskError" class="notice error-notice">{{taskError}}</p>
  <pre v-if="taskLog.length" class="task-log">{{taskLog.map(line=>line.t).join('\n')}}</pre>
  <p v-else-if="!taskError" class="muted">{{ t("Aucune ligne de journal disponible pour le moment.") }}</p>
 </div>
</section>
<div v-if="resources.length" class="resource-inventory"><div class="section-heading"><div><p class="eyebrow">{{ t("INVENTAIRE EN DIRECT") }}</p><h2>{{ t("Nœuds et machines") }}</h2></div><small class="muted">{{resources.length}} {{ t('nœud(s)') }}</small></div>
<article v-for="node in resources" :key="node.node" class="node-card"><div class="node-heading"><strong>{{node.node}} — {{node.status}}</strong><small class="muted">{{node.maxcpu??'—'}} CPU · uptime {{Math.floor((node.details?.uptime??0)/86400)}} j</small></div>
<div class="usage-grid"><div class="usage-card"><div><span>{{ t("CPU") }}</span><strong>{{Math.round((node.details?.cpu??0)*100)}}%</strong></div><div class="resource-bar"><span :style="{width:Math.min(100,(node.details?.cpu??0)*100)+'%'}"></span></div></div><div class="usage-card"><div><span>{{ t("Mémoire") }}</span><strong>{{percent(node.details?.memory?.used,node.details?.memory?.total)}}%</strong></div><div class="resource-bar"><span :style="{width:percent(node.details?.memory?.used,node.details?.memory?.total)+'%'}"></span></div><small>{{bytes(node.details?.memory?.used)}} / {{bytes(node.details?.memory?.total)}}</small></div></div>
<div class="chart-panel"><h3>{{ t("Historique CPU, RAM et réseau — Proxmox RRD") }}</h3><p v-if="node.rrdError" class="muted">{{ t('Historique indisponible :') }} {{node.rrdError}} {{ t('Vérifie les droits de lecture des métriques sur le token Proxmox.') }}</p><VChart v-else-if="node.rrd.length" class="resource-chart"  :option="chartOption(node.rrd)" autoresize /><p v-else class="muted">{{ t("Aucune mesure historique disponible pour cette période.") }}</p></div>
<div class="storage-list"><h3>{{ t("Stockages") }}</h3><p v-if="node.storage.some(disk=>storageHealth(disk.used,disk.total)==='Critique')" class="notice error-notice" role="alert">{{ t("Stockage critique : au moins un espace dépasse 90 % d’occupation.") }}</p><p v-else-if="node.storage.some(disk=>storageHealth(disk.used,disk.total)==='À surveiller')" class="notice" role="status">{{ t("Attention : au moins un espace dépasse 80 % d’occupation.") }}</p><article v-for="disk in node.storage" :key="disk.storage" class="storage-row"><div class="storage-title"><strong>{{disk.storage}}</strong><small>{{disk.type||t('stockage')}} · {{bytes(disk.used)}} / {{bytes(disk.total)}}</small></div><strong>{{percent(disk.used,disk.total)}}% · {{t(storageHealth(disk.used,disk.total))}}</strong><div class="resource-bar"><span :style="{width:percent(disk.used,disk.total)+'%'}"></span></div></article><p v-if="!node.storage.length" class="muted">{{ t("Aucun stockage remonté par l’API.") }}</p></div>
<div class="guest-columns"><div><h3>{{ t("Machines virtuelles QEMU") }}<span>{{node.qemu.length}}</span></h3><article v-for="g in node.qemu" :key="'q'+g.vmid" class="guest-row" :class="{selected:selectedGuest?.node===node.node&&selectedGuest?.type==='qemu'&&selectedGuest?.guest.vmid===g.vmid}" role="button" tabindex="0" @click="toggleGuest(node.node,'qemu',g)" @keydown.enter="toggleGuest(node.node,'qemu',g)"><div><strong>{{g.name||'VM '+g.vmid}}</strong><small>ID {{g.vmid}} · {{g.status}}</small></div><small>{{bytes(g.mem)}} / {{bytes(g.maxmem)}}</small></article><p v-if="!node.qemu.length" class="muted">{{ t("Aucune VM.") }}</p></div><div><h3>{{ t("Conteneurs LXC") }}<span>{{node.lxc.length}}</span></h3><article v-for="g in node.lxc" :key="'l'+g.vmid" class="guest-row" :class="{selected:selectedGuest?.node===node.node&&selectedGuest?.type==='lxc'&&selectedGuest?.guest.vmid===g.vmid}" role="button" tabindex="0" @click="toggleGuest(node.node,'lxc',g)" @keydown.enter="toggleGuest(node.node,'lxc',g)"><div><strong>{{g.name||'CT '+g.vmid}}</strong><small>ID {{g.vmid}} · {{g.status}}</small></div><small>{{bytes(g.mem)}} / {{bytes(g.maxmem)}}</small></article><p v-if="!node.lxc.length" class="muted">{{ t("Aucun conteneur.") }}</p></div></div>
<div v-if="selectedGuest?.node===node.node" class="chart-panel guest-detail-panel">
 <div class="section-heading"><div><p class="eyebrow">{{ t("DÉTAIL DE LA MACHINE") }}</p><h3>{{selectedGuest.guest.name||((selectedGuest.type==='qemu'?'VM ':'CT ')+selectedGuest.guest.vmid)}}</h3></div><button class="text-button" @click="selectedGuest=null;guestRrd=[];guestRrdError='';guestConfig={};guestConfigError=''">{{ t("Fermer") }}</button></div>
 <div class="usage-grid"><div class="usage-card"><div><span>{{ t("État") }}</span><strong>{{selectedGuest.guest.status}}</strong></div></div><div class="usage-card"><div><span>{{ t("Mémoire") }}</span><strong>{{bytes(selectedGuest.guest.mem)}} / {{bytes(selectedGuest.guest.maxmem)}}</strong></div></div><div class="usage-card"><div><span>{{ t("CPU alloué") }}</span><strong>{{selectedGuest.guest.maxcpu??'—'}}</strong></div></div><div class="usage-card"><div><span>{{ t("Disque") }}</span><strong>{{bytes(selectedGuest.guest.disk)}} / {{bytes(selectedGuest.guest.maxdisk)}}</strong></div></div></div>
 <div v-if="auth.user?.role==='admin'" class="guest-actions">
  <button v-if="selectedGuest.guest.status==='stopped'" class="primary-button" :disabled="guestActionLoading" @click="runGuestAction('start')">{{guestActionLoading ? t('Envoi…') : t('Démarrer')}}</button>
  <button v-if="selectedGuest.guest.status==='running'" class="text-button" :disabled="guestActionLoading" @click="runGuestAction('shutdown')">{{guestActionLoading ? t('Envoi…') : t('Arrêter proprement')}}</button>
  <button v-if="selectedGuest.guest.status==='running'" class="text-button" :disabled="guestActionLoading" @click="runGuestAction('reboot')">{{guestActionLoading ? t('Envoi…') : t('Redémarrer')}}</button>
 </div>
 <p v-if="guestActionMessage" class="notice success-notice" role="status">{{guestActionMessage}}</p>
 <h3>{{ t("Configuration") }}</h3>
 <div v-if="auth.user?.role==='admin'&&selectedGuest.guest.status==='stopped'" class="guest-actions"><button class="text-button" :disabled="guestConfigLoading" @click="openGuestConfigEditor">{{ t("Modifier la configuration") }}</button></div>
 <p v-if="configSaveMessage" class="notice success-notice" role="status">{{configSaveMessage}}</p>
 <div v-if="configEditorOpen&&auth.user?.role==='admin'" class="panel provisioning-panel">
  <h3>{{ t('Modifier') }} {{t(selectedGuest.type === 'qemu' ? 'la VM' : 'le conteneur')}} {{selectedGuest.guest.vmid}}</h3>
  <p class="muted">{{ t("Modification autorisée uniquement lorsque la machine est arrêtée. Les changements sont enregistrés dans le journal d’audit.") }}</p>
  <form class="provisioning-form" @submit.prevent="saveGuestConfig">
   <label>{{t(selectedGuest.type === 'qemu' ? 'Nom du serveur' : 'Hostname du conteneur')}}<input v-model.trim="configForm.name" required maxlength="63" pattern="[A-Za-z0-9][A-Za-z0-9._-]*"></label>
   <label>{{ t("VCPU") }}<input v-model.number="configForm.cores" type="number" min="1" max="64" step="1" required></label>
   <label>{{ t("RAM (MiB)") }}<input v-model.number="configForm.memory" type="number" :min="selectedGuest.type==='qemu'?512:256" max="1048576" step="1" required></label>
   <label class="toggle-label"><input v-model="configForm.onboot" type="checkbox">{{ t("Démarrer automatiquement avec le nœud") }}</label>
   <p v-if="configSaveError" class="notice error-notice" role="alert">{{configSaveError}}</p>
   <div class="guest-actions"><button class="primary-button" type="submit" :disabled="configSaving">{{configSaving ? t('Enregistrement…') : t('Enregistrer')}}</button><button class="text-button" type="button" :disabled="configSaving" @click="configEditorOpen=false">{{ t("Annuler") }}</button></div>
  </form>
 </div>
 <section v-if="auth.user?.role==='admin'&&selectedGuest.guest.status==='stopped'" class="snapshot-panel">
  <div class="section-heading"><div><p class="eyebrow">{{ t("RÉSEAU") }}</p><h3>{{ t("Interfaces réseau") }}</h3></div><button class="text-button" :disabled="guestConfigLoading||networkSaving||!Object.keys(guestConfig).some(key=>/^net(?:[0-9]|[12][0-9]|3[01])$/.test(key))" @click="openGuestNetworkEditor">{{ t("Configurer une interface") }}</button></div>
  <p class="muted">{{ t("Le bridge, le pare-feu et le VLAN d’une interface existante sont modifiables. Le modèle de carte, l’adresse MAC et les autres options sont préservés.") }}</p>
  <div v-if="networkEditorOpen" class="panel provisioning-panel">
   <form class="provisioning-form" @submit.prevent="saveGuestNetwork">
    <label>{{ t("Interface") }}<select v-model="networkForm.interfaceName" @change="loadNetworkInterface"><option v-for="networkInterface in networkInterfaces" :key="networkInterface" :value="networkInterface">{{networkInterface}}</option></select></label>
    <label>{{ t("Bridge") }}<input v-model.trim="networkForm.bridge" required maxlength="64" pattern="[A-Za-z0-9_.-]{1,64}" placeholder="vmbr0"></label>
    <label class="toggle-label"><input v-model="networkForm.firewall" type="checkbox">{{ t("Pare-feu activé") }}</label>
    <label>{{ t("Tag VLAN (facultatif)") }}<input v-model="networkForm.vlanTag" type="number" min="1" max="4094" step="1" :placeholder="t('Aucun')"></label>
    <p v-if="networkSaveError" class="notice error-notice" role="alert">{{networkSaveError}}</p>
    <div class="guest-actions"><button class="primary-button" type="submit" :disabled="networkSaving">{{networkSaving ? t('Enregistrement…') : t('Enregistrer le réseau')}}</button><button class="text-button" type="button" :disabled="networkSaving" @click="networkEditorOpen=false">{{ t("Annuler") }}</button></div>
   </form>
  </div>
  <p v-if="networkSaveMessage" class="notice success-notice" role="status">{{networkSaveMessage}}</p>
 </section>
 <section v-if="auth.user?.role==='admin'&&selectedGuest.guest.status==='stopped'" class="snapshot-panel">
  <div class="section-heading"><div><p class="eyebrow">{{ t("STOCKAGE") }}</p><h3>{{ t("Agrandir un disque") }}</h3></div><button class="text-button" :disabled="guestConfigLoading||diskResizeSaving||!availableResizeDisks().length" @click="openDiskResize">{{ t("Configurer") }}</button></div>
  <p class="muted">{{ t("Agrandissement uniquement, sans réduction. La machine doit être arrêtée. Après l’opération, étends également la partition et le système de fichiers dans l’invité si nécessaire.") }}</p>
  <p v-if="diskResizeMessage" class="notice success-notice" role="status">{{diskResizeMessage}}</p>
  <div v-if="diskResizeOpen" class="panel provisioning-panel">
   <form class="provisioning-form" @submit.prevent="resizeGuestDisk">
    <label>{{ t("Disque") }}<select v-model="diskResizeForm.disk" required><option v-for="disk in availableResizeDisks()" :key="disk.key" :value="disk.key">{{disk.key}} — {{disk.description}}</option></select></label>
    <label>{{ t("Augmentation (Go)") }}<input v-model.number="diskResizeForm.increaseGb" type="number" min="1" max="2048" step="1" required></label>
    <p v-if="diskResizeError" class="notice error-notice" role="alert">{{diskResizeError}}</p>
    <div class="guest-actions"><button class="primary-button" type="submit" :disabled="diskResizeSaving||!diskResizeForm.disk">{{diskResizeSaving ? t('Envoi…') : t('Agrandir un disque')}}</button><button class="text-button" type="button" :disabled="diskResizeSaving" @click="diskResizeOpen=false">{{ t("Annuler") }}</button></div>
   </form>
  </div>
 </section>
 <p v-if="guestConfigLoading" class="muted">{{ t("Chargement de la configuration…") }}</p>
 <p v-else-if="guestConfigError" class="muted">{{ t('Configuration indisponible :') }} {{guestConfigError}}</p>
 <div v-else-if="Object.keys(guestConfig).length" class="guest-config-grid"><div v-for="(value,key) in guestConfig" :key="key" class="guest-config-item"><span>{{configLabel(String(key))}}</span><strong>{{value}}</strong></div></div>
 <p v-else class="muted">{{ t("Aucun paramètre de configuration disponible.") }}</p>
 <section class="snapshot-panel">
  <div class="section-heading"><div><p class="eyebrow">{{ t("PROTECTION") }}</p><h3>{{ t("Snapshots") }}</h3></div><button class="text-button" :disabled="snapshotsLoading||snapshotActionLoading" @click="loadSnapshots">{{snapshotsLoading ? t('Chargement…') : t('Actualiser')}}</button></div>
  <p v-if="snapshotsError" class="notice error-notice">{{snapshotsError}}</p>
  <p v-else-if="snapshotsLoading&&!snapshots.length" class="muted">{{ t("Chargement des snapshots…") }}</p>
  <p v-else-if="!snapshots.length" class="muted">{{ t("Aucun snapshot pour cette machine.") }}</p>
  <div v-else class="task-history-list">
   <div v-for="snapshot in snapshots" :key="snapshot.name" class="task-history-row">
    <span><strong>{{snapshot.name}}</strong><small>{{snapshot.snaptime?new Date(snapshot.snaptime*1000).toLocaleString(locale === 'en' ? 'en-US' : 'fr-FR'):t('Date inconnue')}}<template v-if="snapshot.description"> · {{snapshot.description}}</template></small></span>
    <span v-if="auth.user?.role==='admin'" class="guest-actions">
     <button class="text-button" :disabled="snapshotActionLoading" @click="runSnapshotAction('rollback',snapshot.name)">{{ t('Restaurer') }}</button>
     <button class="danger-button" :disabled="snapshotActionLoading" @click="runSnapshotAction('delete',snapshot.name)">{{ t('Supprimer') }}</button>
    </span>
   </div>
  </div>
  <form v-if="auth.user?.role==='admin'" class="snapshot-create" @submit.prevent="runSnapshotAction('create')">
   <label>{{ t('Nom du snapshot') }}<input v-model.trim="snapshotName" required maxlength="40" pattern="[A-Za-z0-9][A-Za-z0-9._-]{0,39}" :placeholder="t('avant-mise-a-jour')"></label>
   <label>{{ t('Description') }}<input v-model.trim="snapshotDescription" maxlength="255" :placeholder="t('Optionnelle')"></label>
   <button class="primary-button" type="submit" :disabled="snapshotActionLoading||!snapshotName.trim()">{{t(snapshotActionLoading?'Opération…':'Créer un snapshot')}}</button>
  </form>
 </section>
 <section class="snapshot-panel backup-panel">
  <div class="section-heading"><div><p class="eyebrow">{{ t('RÉTENTION') }}</p><h3>{{ t('Sauvegardes') }}</h3></div><button class="text-button" :disabled="backupsLoading||backupActionLoading" @click="loadBackups">{{t(backupsLoading?'Chargement…':'Actualiser')}}</button></div>
  <p v-if="backupsError" class="notice error-notice">{{backupsError}}</p>
  <p v-if="backupMessage" class="notice success-notice" role="status">{{backupMessage}}</p>
  <p v-if="backupsLoading&&!backups.length" class="muted">{{ t('Chargement des sauvegardes…') }}</p>
  <p v-else-if="!backups.length" class="muted">{{ t('Aucune sauvegarde trouvée pour cette machine.') }}</p>
  <div v-else class="task-history-list">
   <div v-for="backup in backups" :key="backup.volid" class="task-history-row">
    <span><strong>{{backup.volid}}</strong><small>{{backup.ctime?new Date(backup.ctime*1000).toLocaleString(locale === 'en' ? 'en-US' : 'fr-FR'):t('Date inconnue')}} · {{bytes(backup.size)}}<template v-if="backup.notes"> · {{backup.notes}}</template></small></span>
    <button v-if="auth.user?.role==='admin'" class="text-button" :disabled="backupActionLoading" @click="probeBackup(backup)">{{t('Lire la vérification')}}</button>
    <button v-if="auth.user?.role==='admin'" class="text-button" :disabled="backupActionLoading" @click="runBackupAction('restore',backup)">{{ t('Restaurer vers un nouvel ID') }}</button>
   </div>
  </div>
  <div v-if="auth.user?.role==='admin'" class="snapshot-create">
   <label>{{ t('Stockage de sauvegarde') }}<select v-model="backupStorage" :disabled="backupActionLoading||!backupStorages.length"><option v-for="storage in backupStorages" :key="storage.storage" :value="storage.storage">{{storage.storage}}</option></select></label>
   <button class="primary-button" :disabled="backupActionLoading||!backupStorage" @click="runBackupAction('create')">{{t(backupActionLoading?'Opération…':'Lancer une sauvegarde')}}</button>
   <label>{{ t('ID de destination pour restauration') }}<input v-model.number="restoreTargetVmid" type="number" min="100" max="999999999" step="1"></label>
   <small class="muted">{{ t('La restauration crée une nouvelle VM/CT et refuse un ID déjà présent sur le nœud.') }}</small>
  </div>
 </section>
 <h3>{{ t('Historique de la machine') }}</h3><p v-if="guestRrdLoading" class="muted">{{ t('Chargement des métriques…') }}</p><p v-else-if="guestRrdError" class="muted">{{ t('Historique indisponible :') }} {{guestRrdError}}</p><VChart v-else-if="guestRrd.length" class="resource-chart" :option="chartOption(guestRrd)" autoresize /><p v-else class="muted">{{ t('Aucune mesure historique disponible pour cette machine sur cette période.') }}</p>
</div>
</article></div>
<div v-else-if="selectedServer" class="empty-state compact-empty"><p class="muted">{{ t('Aucune donnée chargée pour ce serveur. Lance une actualisation.') }}</p></div></section>
<section v-else class="empty-state"><div class="empty-icon">⌘</div><h2>{{ t('Aucun serveur connecté') }}</h2><p class="muted">{{ t('Enregistre ton premier serveur Proxmox pour commencer.') }}</p><button v-if="auth.user?.role==='admin'" class="primary-button" @click="showForm=true">{{ t('Ajouter mon premier serveur') }}</button></section>
<p class="footer-note">{{ t('ProxOS · Données live actualisées toutes les 30 secondes · Historique fourni par Proxmox · Secrets API conservés côté serveur.') }}</p></main>
</template>
