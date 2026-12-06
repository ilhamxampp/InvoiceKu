import type { APIRoute } from 'astro';import {clearSession} from '../../../lib/auth';
export const POST:APIRoute=({request})=>new Response(null,{status:303,headers:{Location:'/login','Set-Cookie':clearSession(request)}});
