import './library'
import '@/features/workbench/studio.css'
import '@/features/workbench/finish.css'
import '@/styles/eyra-glass.css'
import '@/features/workbench/eyra.css'
import '@/features/workbench/entry.css'
import './welcome.css'
import './desktop.css'
import './home.css'
import './palette.css'
import './agent-tools.css'
if(location.pathname==='/canvas') void import('./canvas')
else void import('./client')
