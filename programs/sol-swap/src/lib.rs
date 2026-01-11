pub mod constants;
pub mod error;
pub mod instructions;
pub mod state;

use anchor_lang::prelude::*;

pub use constants::*;
pub use instructions::*;
pub use state::*;

declare_id!("BK8PFTkAGSWj41nndYVfpQY4rnWU5j6FFXX6tHkZUMEH");

#[program]
pub mod sol_swap {
    use super::*;

    pub fn make_offer(ctx: Context<MakeOffer>, id: u64,token_a_offered_amount : u64, token_b_wanted_amount: u64) 
    -> Result<()> {
     instructions::send_offered_tokens_to_valut(&ctx, token_a_offered_amount)?;
     instructions::save_offer(ctx, id, token_b_wanted_amount)
    }
}
