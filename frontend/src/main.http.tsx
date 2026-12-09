/** Real-API entry point. It must not import anything from api/mock. */
import { ApiClient, browserLock, browserStore } from './api/client';
import { httpTransport } from './api/httpTransport';
import { mount } from './mount';

const KEY = 'fleetaxis.tokens';
mount(new ApiClient(httpTransport('/api/v1'), browserStore(KEY), browserLock('fleetaxis.refresh')), KEY, null);
