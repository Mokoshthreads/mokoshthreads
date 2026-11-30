#!/usr/bin/env python3
"""Find reusable Wikimedia Commons photo candidates, without publishing them."""
import json
from pathlib import Path
import re
import urllib.parse
import urllib.request
from draft_resources import PageText, PublicRedirects, public_url, save_json

ALLOWED = {'Public domain', 'CC0'} | {f'{kind} {version}' for kind in ('CC BY', 'CC BY-SA') for version in ('2.0','2.5','3.0','4.0')}
AGENT = 'MokoshThreadsEditorial/1.0 (https://mokoshthreads.com; article image research)'


def plain(value):
    p=PageText();p.feed(value);return re.sub(r'\s+',' ',' '.join(p.parts)).strip()


def credit_for(page):
    info=page.get('imageinfo',[{}])[0];metadata=info.get('extmetadata',{})
    get=lambda name: metadata.get(name,{}).get('value','')
    license_name=plain(get('LicenseShortName'))
    if license_name not in ALLOWED or info.get('mime')!='image/jpeg':
        return None
    source=info.get('descriptionurl','');download=info.get('thumburl') or info.get('url','')
    if urllib.parse.urlsplit(source).hostname!='commons.wikimedia.org' or urllib.parse.urlsplit(download).hostname!='upload.wikimedia.org':
        return None
    artist=plain(get('Artist'))
    if not artist:return None
    license_url=get('LicenseUrl').replace('http://creativecommons.org/','https://creativecommons.org/')
    if not license_url:license_url=source
    if urllib.parse.urlsplit(license_url).scheme!='https':return None
    return {'title':page['title'],'artist':artist,'license':license_name,'license_url':license_url,
            'source_url':source,'original_url':info.get('url'),'download_url':download,
            'modifications':'Wikimedia Commons thumbnail; no further image edits.'}


def read(url,limit):
    public_url(url);opener=urllib.request.build_opener(PublicRedirects())
    with opener.open(urllib.request.Request(url,headers={'User-Agent':AGENT}),timeout=35) as response:
        public_url(response.url);raw=response.read(limit+1)
    if len(raw)>limit:raise ValueError('Image research response exceeds limit.')
    return raw


def main():
    root=Path(__file__).resolve().parents[1];request=json.loads((root/'_editorial/research-request.json').read_text());search=request.get('commons_image_search')
    if not search:return
    id=request['topic_id'];queue=json.loads((root/'_editorial/queue.json').read_text())
    if id not in {t['id'] for t in queue['topics']}:raise ValueError('Unknown image topic.')
    folder=root/'_editorial/image-candidates'/id;folder.mkdir(parents=True,exist_ok=True)
    query=urllib.parse.urlencode({'action':'query','format':'json','generator':'search','gsrsearch':search,'gsrnamespace':6,'gsrlimit':10,'prop':'imageinfo','iiprop':'url|extmetadata|mime|size','iiurlwidth':1200})
    result={'search':search,'candidates':[],'errors':[]}
    try:
        payload=json.loads(read('https://commons.wikimedia.org/w/api.php?'+query,2_000_000))
        for page in sorted(payload.get('query',{}).get('pages',{}).values(),key=lambda p:p.get('index',999)):
            credit=credit_for(page)
            if not credit:continue
            try:
                raw=read(credit['download_url'],10_000_000)
                if not raw.startswith(b'\xff\xd8\xff'):raise ValueError('Candidate is not a JPEG.')
                name=f'candidate-{len(result["candidates"])+1}.jpg';(folder/name).write_bytes(raw);credit['file']=name;result['candidates'].append(credit)
            except (OSError,ValueError) as error:result['errors'].append(type(error).__name__)
            if len(result['candidates'])==2:break
    except (OSError,ValueError) as error:result['errors'].append(type(error).__name__+': '+str(error)[:300])
    save_json(folder/'credits.json',result)
    lines=['# Wikimedia Commons image candidates','', 'These are privately staged candidates, not published article assets.','']
    for x in result['candidates']:
        lines += [f'## {x["file"]}', '',x['title'], '',f'Photo: {x["artist"]}. [{x["license"]}]({x["license_url"]}). [Source]({x["source_url"]}).',x['modifications'],'']
    (folder/'README.md').write_text('\n'.join(lines));print('Reusable image candidates:',len(result['candidates']))


if __name__=='__main__':main()
