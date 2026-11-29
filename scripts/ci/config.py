import os

BASE_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
LOCAL_DIR = os.path.join(BASE_DIR, '_local')
JSON_DB_FILE = os.path.join(BASE_DIR, 'data', 'episodes.json')
STATE_FILE = os.path.join(BASE_DIR, 'data', 'state.json')

VALID_CHANNELS = [
    'sony sab',
    'sony pal',
    'taarak mehta ka ooltah chashmah',
    'taarak mehta ka ooltah chashmah episodes',
    'taarak mehta ka ooltah chashmah movies',
    'liv comedy',
]
