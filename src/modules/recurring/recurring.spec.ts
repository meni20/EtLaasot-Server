import { RecurringService } from './recurring.module';
import { AuthorizationService } from '../auth/authorization.service';
describe('recurring activity isolation and reuse',()=>{
 const actor={userId:'admin',roles:[{roleId:10000,branchId:'branch-a'}]};
 const activity={id:'activity-a',branch_id:'branch-a',activity_year:2026,event_id:'roster-a',archived:false};
 function setup(row=activity){
   const db={query:jest.fn().mockResolvedValue([row]),transaction:jest.fn(async work=>work({}))};
   const attendees={addAttendee:jest.fn(),createManualPairing:jest.fn(),deletePairingWithAttendees:jest.fn()};
   const auth=new AuthorizationService();
   return {db,attendees,service:new RecurringService(db as never,attendees as never,auth)};
 }
 it('rejects unauthorized branches for all activity lookups',async()=>{
   const {service}=setup({...activity,branch_id:'branch-b'});
   await expect(service.activity(actor,'activity-b')).rejects.toThrow();
   await expect(service.list(actor,'branch-b')).rejects.toThrow();
 });
 it('delegates pairings to the existing event service using the resolved activity event',async()=>{
   const {service,attendees}=setup();
   await service.action(actor,'activity-a',{action:'pair',mentorId:'mentor',traineeId:'trainee'});
   expect(attendees.createManualPairing).toHaveBeenCalledWith('roster-a','mentor','trainee',actor);
   await service.action(actor,'activity-a',{action:'unpair',pairingId:'foreign-pair'});
   expect(attendees.deletePairingWithAttendees).toHaveBeenCalledWith('roster-a','foreign-pair',actor);
 });
 it('blocks mutations after archival and attendance outside the activity year',async()=>{
   const archived=setup({...activity,archived:true});
   await expect(archived.service.action(actor,'activity-a',{action:'register',userId:'user'})).rejects.toThrow();
   const {service}=setup();
   await expect(service.action(actor,'activity-a',{action:'session',date:'2027-01-01'})).rejects.toThrow();
   await expect(service.action(actor,'activity-a',{action:'session',date:'2026-02-30'})).rejects.toThrow();
 });
 it('rejects moving existing records into another activity year',async()=>{
   const {service}=setup();
   await expect(service.save(actor,{branchId:'branch-a',year:2027,name:'פעילות',weekday:1,kind:'playroom',archived:false},'activity-a')).rejects.toThrow();
 });
});
