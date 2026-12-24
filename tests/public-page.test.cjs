'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {routable,allowed,plain,readPage}=require('../app/public-page.cjs')
test('reader excludes address literals, non-public hosts, ports and login links',()=>{
  assert.equal(allowed('https://docs.python.org/3/library/pathlib.html#part').href,'https://docs.python.org/3/library/pathlib.html')
  for(const address of ['https://example.local/a','https://localhost','http://example.org','https://[::1]/',
    'https://127.0.0.1','https://example.org:8000','https://user:secret@example.org','https://example.org/login/',
    'https://example.org/?signature=example','https://example.org/?%74oken=example','file:///tmp/document']){
    assert.equal(allowed(address),undefined)
  }
})
test('only public IPv4 destinations can be dialed',()=>{
  for(const ip of ['::1','127.0.0.1','10.1.1.1','100.64.20.9','172.27.3.4','192.168.2.3','224.2.3.4','203.0.113.4','169.254.2.3','0.0.0.0','192.0.2.12']){
    assert.equal(routable(ip),false)
  }
  assert.equal(routable('8.8.8.8'),true)
})
test('reader returns bounded text without scripts or page navigation',()=>{
  assert.equal(plain('<head>Metadata</head><nav>menu</nav><p>One &amp; two</p><script>ignored</script><style>hidden</style><footer>links</footer>',true),'One & two')
  assert(plain('x'.repeat(10000),false).length<=8000)
  assert.equal(plain('正文<SCRIPT>'+('<script>'.repeat(2000)),true),'正文')
})
test('cancelling before dispatch returns no text',async()=>{
  const ctrl=new AbortController()
  ctrl.abort()
  await assert.rejects(readPage('https://example.org/',ctrl.signal),{name:'AbortError'})
})
