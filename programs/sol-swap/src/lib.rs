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

    pub fn take_offer(ctx: Context<TakeOffer>, token_b_wanted_amount: u64) -> Result<()> {
     instructions::take_offer::send_wanted_tokens_to_maker(&ctx, token_b_wanted_amount)?;
     instructions::take_offer::withdraw_and_close_vault(ctx)?;
     Ok(())

    }
}
