import mongoose from "mongoose";

const userSchema = new mongoose.Schema({
  name:{type:String,required:true},
  email:{type:String,required:true,unique:true},
  password:{type:String,required:true},
  googleId:{type:String,default:"",sparse:true},
  authProvider:{type:String,enum:["local","google"],default:"local"},
  forgotPasswordOtp:{type:String,default:""},
  forgotPasswordOtpExpiry:{type:Date,default:null},
  forgotPasswordOtpVerified:{type:Boolean,default:false},
  forgotPasswordResetFlowId:{type:String,default:""},
  forgotPasswordResetAuthDigest:{type:String,default:""},
  forgotPasswordResetAuthExpiry:{type:Date,default:null},
  forgotPasswordResetAuthConsumed:{type:Boolean,default:false},
  address:{type:String,default:""},
  city:{type:String,default:""},
  state:{type:String,default:""},
  zipCode:{type:String,default:""},
  phone:{type:String,default:""},
  image:{type:String,default:""},
  role:{type:String,default:"user"},
  isActive:{type:Boolean,default:true},
  isDeleted: {type:Boolean,default:false},
  sessionVersion: {type:Number,default:0},
  deletedAt: {type:Date,default:null},
  deletedReason: {type:String,default:""},
  termsConsent: {
    accepted: {type:Boolean,default:false},
    termsVersion: {type:String,default:""},
    privacyVersion: {type:String,default:""},
    acceptedAt: {type:Date,default:null},
  },
  cart: [
  {
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product"
    },
    quantity: {
      type: Number,
      required: true
    },
    size: {
      type: String,
      default: ""
    }
  }
]
}, { timestamps: true });
 
export default mongoose.model("User",userSchema);
