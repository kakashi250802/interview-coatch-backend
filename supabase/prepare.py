"""Turn a fresh copy of Supabase's docker/ folder into the isolated Interview Coach instance.

Run inside the project folder on the server after `cp .env.example .env` and
`sh utils/generate-keys.sh --update-env`. Secrets stay in .env (0600); nothing here is secret.
Only db, auth, rest, storage and the gateway are started (see DEPLOYMENT.md).
"""
from pathlib import Path
import re

DOMAIN = 'https://interviewcoach-supabase.andrewtechsolutions.com'
env = {
    'SUPABASE_PUBLIC_URL': DOMAIN,
    'API_EXTERNAL_URL': DOMAIN + '/auth/v1',
    'SITE_URL': 'interviewcoach://',
    'API_GW_HTTP_PORT': '18100',
    # Email sign-in is a 6-digit code (see the compose additions below); SMTP_* are set by hand (secret).
    'ENABLE_EMAIL_SIGNUP': 'true',
    'ENABLE_EMAIL_AUTOCONFIRM': 'false',
    'SMTP_SENDER_NAME': 'Interview Coach',
    'ENABLE_PHONE_SIGNUP': 'false',
    'ENABLE_ANONYMOUS_USERS': 'false',
    'STUDIO_DEFAULT_ORGANIZATION': 'Interview Coach',
    'STUDIO_DEFAULT_PROJECT': 'Interview Coach',
    'APPLE_ENABLED': 'true',
    'APPLE_CLIENT_ID': 'com.andrewtechsolutions.interviewcoach',
    # Native Google sign-in: the iOS OAuth client (public id, no secret needed for ID tokens).
    'GOOGLE_ENABLED': 'true',
    'GOOGLE_CLIENT_ID': '379044133218-eu6eduab6t72mo8fie38ichqadhkgl0e.apps.googleusercontent.com',
    'GOOGLE_SECRET': '',
}

p = Path('.env')
s = p.read_text()
for key, value in env.items():
    if re.search(rf'^{key}=', s, flags=re.M):
        s = re.sub(rf'^{key}=.*$', f'{key}={value}', s, flags=re.M)
    else:
        s += f'\n{key}={value}'
p.write_text(s + '\n')
p.chmod(0o600)

c = Path('docker-compose.yml')
s = c.read_text()
s = re.sub(r'^name: \w+', 'name: interviewcoach', s, count=1, flags=re.M)
s = re.sub(r'container_name: (?:shiftlino-)?supabase-', 'container_name: interviewcoach-supabase-', s)
s = s.replace('realtime-dev.shiftlino-realtime', 'realtime-dev.interviewcoach-realtime')
s = s.replace('realtime-dev.supabase-realtime', 'realtime-dev.interviewcoach-realtime')
# Never publish database ports on the host's public interface.
s = s.replace('- ${POSTGRES_PORT}:5432', '- 127.0.0.1:15433:5432')
s = s.replace('- 127.0.0.1:15432:5432', '- 127.0.0.1:15433:5432')
s = s.replace('- ${POOLER_PROXY_PORT_TRANSACTION}:6543', '- 127.0.0.1:16544:6543')
s = s.replace('- 127.0.0.1:16543:6543', '- 127.0.0.1:16544:6543')
s = s.replace('- ${API_GW_HTTP_PORT:-${KONG_HTTP_PORT:-8000}}:8000/tcp', '- 127.0.0.1:${API_GW_HTTP_PORT:-8000}:8000/tcp')
c.write_text(s)
print('Prepared Interview Coach config')
