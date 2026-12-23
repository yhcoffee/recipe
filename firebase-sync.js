// Firebase Web SDK: browser modules. A bundler is not necessary for this small static site.
import {initializeApp} from 'https://www.gstatic.com/firebasejs/13.1.0/firebase-app.js';
import {initializeAuth,inMemoryPersistence,onAuthStateChanged,signInWithEmailAndPassword,signOut} from 'https://www.gstatic.com/firebasejs/13.1.0/firebase-auth.js';
import {getDatabase,ref,onValue,get,set,runTransaction} from 'https://www.gstatic.com/firebasejs/13.1.0/firebase-database.js';

// Firebase may omit null-valued properties; compare the exact server records,
 // ignoring object key order, rather than the normalized editor representation.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));
  return value;
}
function sameRecord(a,b) { return JSON.stringify(canonical(a))===JSON.stringify(canonical(b)); }

function recipeNameKey(name){return String(name??'').normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();}
function recipeMutation(current,recipe,expected,replace=false){
  const conflict={code:'recipe/conflict'};
  if(!current||!Array.isArray(current.categories)||!current.categories.includes(recipe.category)||
      (current.recipes!=null&&!Array.isArray(current.recipes)))return conflict;
  const rows=(current.recipes||[]).slice(),index=rows.findIndex(row=>row?.id===recipe.id);
  if(expected?(index<0||!sameRecord(rows[index],expected)):index>=0)return conflict;
  if(!recipeNameKey(recipe.name))return conflict;
  // Legacy duplicate records can be edited in place, but a new name/record must be unique.
  // An explicit replacement also requires a single matching name at transaction time.
  if((replace||!expected||recipeNameKey(expected.name)!==recipeNameKey(recipe.name))&&
      rows.some((row,i)=>i!==index&&recipeNameKey(row?.name)===recipeNameKey(recipe.name)))return {code:'recipe/duplicate'};
  if(expected)rows[index]={...rows[index],...recipe};else rows.push(recipe);
  return {data:{...current,recipes:rows}};
}

const config = window.YIHUI_FIREBASE_CONFIG;
const send = (name, detail={})=>window.dispatchEvent(new CustomEvent('yihui-firebase-'+name,{detail}));
const configured = config && ['apiKey','authDomain','databaseURL','projectId','appId','adminUid'].every(k=>
  typeof config[k]==='string' && config[k].trim() && !/^(PASTE_|YOUR_)/.test(config[k]) && !config[k].includes('YOUR_'));
if (!configured) {
  send('unconfigured');
} else {
  try {
    const app=initializeApp(config);
    // Keep admin credentials in memory only. Closing, reloading, or navigating away from this document requires a fresh sign-in.
    const auth=initializeAuth(app,{persistence:inMemoryPersistence});
    const database=getDatabase(app);
    const library=ref(database,'library');
    let connected=false,starting=false,subscribed=false;
    window.YihuiFirebase = {
      signIn: async(email,password)=>(await signInWithEmailAndPassword(auth,email,password)).user,
      signOut: ()=>signOut(auth),
      save: data=>set(library,data),
      saveRecipe: async (recipe, expected, options={}) => {
        if (auth.currentUser?.uid !== config.adminUid || !connected) throw Error('Not connected or authorized.');
        let reason='recipe/conflict';
        const result=await runTransaction(library,current=>{
          const change=recipeMutation(current,recipe,expected,options.replace===true);
          reason=change.code||'recipe/conflict';
          return change.data;
        },{applyLocally:false});
        if(!result.committed) {
          const error=Error(reason==='recipe/duplicate'?'A recipe with this name already exists.':'The shared recipe or category changed.');
          error.code=reason;error.data=result.snapshot.val();throw error;
        }
        return result.snapshot.val();
      },
      reload: async()=> (await get(library)).val(),
      initializeIfEmpty: data =>runTransaction(library,current=>current===null?data:undefined,{applyLocally:false}),
    };
    onAuthStateChanged(auth,user=>send('auth',{uid:user?.uid||null}),e=>send('error',{message:e.message}));
    // A freshly opened device must see a server-backed snapshot, not the embedded copy.
    const fail=error=>send('error',{message:error.message||String(error)});
    onValue(ref(database,'.info/connected'),async connection=>{
      connected=connection.val()===true;
      if(!connected||starting||subscribed)return;
      starting=true;
      try{
        const snapshot=await get(library);
        if(!connected)return;
        const initial=snapshot.val();
        send('data',{data:initial});
        subscribed=true;
        // The listener immediately echoes the confirmed read. Skip only that identical echo.
        let first=true;
        const initialKey=JSON.stringify(initial);
        onValue(library,snapshot=>{
          if(!connected)return;
          const data=snapshot.val();
          if(first){first=false;if(JSON.stringify(data)===initialKey)return;}
          send('data',{data});
        },fail);
      }catch(error){fail(error)}finally{starting=false}
    },fail);
  } catch(error) {
    send('error',{message:error.message||String(error)});
  }
}
