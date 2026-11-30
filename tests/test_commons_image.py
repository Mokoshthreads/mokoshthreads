import sys
from pathlib import Path
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from find_commons_image import credit_for

class ImageLicenseTests(unittest.TestCase):
 def page(self,license):
  return {'title':'File:Molnija.jpg','imageinfo':[{'mime':'image/jpeg','descriptionurl':'https://commons.wikimedia.org/wiki/File:Molnija.jpg','url':'https://upload.wikimedia.org/example.jpg','extmetadata':{'LicenseShortName':{'value':license},'LicenseUrl':{'value':'https://creativecommons.org/licenses/by-sa/4.0/'},'Artist':{'value':'<a href="https://example.org">Photographer</a><script>ignore()</script>'}}}]}
 def test_free_license_credit_is_plain_text(self):
  self.assertEqual(credit_for(self.page('CC BY-SA 4.0'))['artist'],'Photographer')
 def test_noncommercial_or_unknown_license_is_not_accepted(self):
  for license in ('CC BY-NC 4.0','Fair use','All rights reserved',''):
   self.assertIsNone(credit_for(self.page(license)))
 def test_untrusted_download_host_is_rejected(self):
  p=self.page('CC BY-SA 4.0');p['imageinfo'][0]['url']='https://elsewhere.example/image.jpg';self.assertIsNone(credit_for(p))
